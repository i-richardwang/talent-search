import "@tanstack/react-start/server-only";
import { and, desc, eq, sql } from "drizzle-orm";
import type {
	CopilotSessionDetail,
	CopilotSessionSummary,
	CopilotStoredProposal,
	WorkspaceOp,
} from "#/kernel/workspace-ops";
import type { Actor } from "#/platform/auth/access";
import { db } from "#/platform/db";
import {
	copilotMessage as message,
	searchTurn,
	copilotSession as session,
} from "#/platform/db/schema";
import { withCorpusSnapshot } from "#/platform/db/snapshot";
import { assertModuleEnabled } from "#/platform/runtime/deployment";

const owned = (actor: Actor, id: string) =>
	and(eq(session.id, id), eq(session.ownerId, actor.id));
const titleOf = (title: string) =>
	title
		.trim()
		.replace(/\s+/g, " ")
		.slice(0, 200)
		.replace(/[\uD800-\uDBFF]$/, "");
const summary = ({
	id,
	title,
	searchRootId,
	createdAt,
	updatedAt,
}: typeof session.$inferSelect): CopilotSessionSummary => ({
	id,
	title,
	searchRootId,
	createdAt: createdAt.toISOString(),
	updatedAt: updatedAt.toISOString(),
});

async function ownedRoot(actor: Actor, turnId?: string) {
	assertModuleEnabled("copilot");
	if (!turnId) return null;
	const [turn] = await db
		.select({ root: searchTurn.rootTurnId })
		.from(searchTurn)
		.where(and(eq(searchTurn.ownerId, actor.id), eq(searchTurn.id, turnId)));
	if (!turn) throw new Error("找不到这次搜索");
	return turn.root;
}

export async function listCopilotSessions(actor: Actor, limit = 30) {
	assertModuleEnabled("copilot");
	return withCorpusSnapshot({ account: actor.id }, async (store) =>
		(
			await store
				.select()
				.from(session)
				.where(eq(session.ownerId, actor.id))
				.orderBy(desc(session.updatedAt), desc(session.id))
				.limit(limit)
		).map(summary),
	);
}

export async function loadCopilotSession(
	actor: Actor,
	sessionId: string,
): Promise<CopilotSessionDetail | null> {
	assertModuleEnabled("copilot");
	return withCorpusSnapshot({ account: actor.id }, async (store) => {
		const [row] = await store
			.select()
			.from(session)
			.where(owned(actor, sessionId));
		if (!row) return null;
		const rows = await store
			.select()
			.from(message)
			.where(eq(message.sessionId, sessionId))
			.orderBy(message.id);
		return {
			...summary(row),
			messages: rows.map((m) => ({
				...m,
				createdAt: m.createdAt.toISOString(),
			})),
		};
	});
}

export async function createCopilotSession(
	actor: Actor,
	{ title, searchRootId }: { title: string; searchRootId?: string },
) {
	assertModuleEnabled("copilot");
	const [created] = await db
		.insert(session)
		.values({
			ownerId: actor.id,
			title: titleOf(title),
			searchRootId: await ownedRoot(actor, searchRootId),
		})
		.returning();
	if (!created) throw new Error("未能新建对话");
	return summary(created);
}

type MessageInput = Omit<
	typeof message.$inferInsert,
	"sessionId" | "createdAt" | "id"
> & { searchRootId?: string };
export async function appendCopilotMessage(
	actor: Actor,
	sessionId: string,
	{ searchRootId, ...input }: MessageInput,
) {
	assertModuleEnabled("copilot");
	const root = await ownedRoot(
		actor,
		searchRootId ?? input.searches?.[0]?.turnId,
	);
	return db.transaction(async (tx) => {
		const [row] = await tx
			.update(session)
			.set({
				updatedAt: sql`clock_timestamp()`,
				title:
					input.role === "user"
						? sql`coalesce(nullif(${session.title}, ''),${titleOf(input.text)})`
						: undefined,
				searchRootId: root
					? sql`coalesce(${session.searchRootId}, ${root})`
					: undefined,
			})
			.where(owned(actor, sessionId))
			.returning({ id: session.id });
		if (!row) throw new Error("找不到这段对话");
		const [saved] = await tx
			.insert(message)
			.values({ ...input, sessionId })
			.returning({ id: message.id });
		if (!saved) throw new Error("未能保存消息");
		return saved.id;
	});
}

type CommitData = Required<
	Pick<CopilotStoredProposal, "committedOps" | "committed" | "receipts">
>;

async function updateProposal(
	actor: Actor,
	sessionId: string,
	messageId: number,
	patch: Partial<CommitData>,
	claim: boolean,
) {
	assertModuleEnabled("copilot");
	const [row] = await db
		.update(message)
		.set({
			proposal: sql`${message.proposal} || ${JSON.stringify(patch)}::jsonb`,
		})
		.where(
			and(
				eq(message.id, messageId),
				eq(message.role, "assistant"),
				eq(message.sessionId, sessionId),
				sql`exists (select 1 from ${session} where ${owned(actor, sessionId)})`,
				sql`${message.proposal} is not null and not (${message.proposal} ? 'committed')`,
				claim ? sql`not (${message.proposal} ? 'committedOps')` : undefined,
			),
		)
		.returning({ id: message.id });
	if (!row) throw new Error("操作不存在或已提交，请刷新对话");
}

// 先原子占用提议，避免两个标签页同时确认；实际执行仍由各命令的独立事务负责。
export async function claimCopilotProposal(
	actor: Actor,
	sessionId: string,
	messageId: number,
	operations: WorkspaceOp[],
) {
	assertModuleEnabled("copilot");
	await updateProposal(
		actor,
		sessionId,
		messageId,
		{ committedOps: operations },
		true,
	);
}
export async function recordCopilotProposalCommit(
	actor: Actor,
	sessionId: string,
	messageId: number,
	commitData: CommitData,
) {
	assertModuleEnabled("copilot");
	await updateProposal(actor, sessionId, messageId, commitData, false);
}
export async function deleteCopilotSession(actor: Actor, sessionId: string) {
	assertModuleEnabled("copilot");
	return (
		(
			await db
				.delete(session)
				.where(owned(actor, sessionId))
				.returning({ id: session.id })
		).length > 0
	);
}
