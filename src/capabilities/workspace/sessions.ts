import "@tanstack/react-start/server-only";
import { and, desc, eq, getTableColumns, sql } from "drizzle-orm";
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
	roots = [],
	latestTurnId = searchRootId,
	running = false,
}: typeof session.$inferSelect & {
	roots?: string[];
	latestTurnId?: string | null;
	running?: boolean;
}): CopilotSessionSummary => ({
	id,
	title,
	searchRootId,
	createdAt: createdAt.toISOString(),
	latestTurnId,
	running,
	searchRootIds: [...new Set(searchRootId ? [searchRootId, ...roots] : roots)],
	updatedAt: updatedAt.toISOString(),
});

async function ownedRoot(actor: Actor, turnId?: string, soft = false) {
	assertModuleEnabled("copilot");
	if (!turnId) return null;
	const [turn] = await withCorpusSnapshot({ account: actor.id }, (store) =>
		store
			.select({ root: searchTurn.rootTurnId })
			.from(searchTurn)
			.where(and(eq(searchTurn.ownerId, actor.id), eq(searchTurn.id, turnId))),
	);
	if (!turn) {
		if (soft) return null;
		throw new Error("找不到这次搜索");
	}
	return turn.root;
}

type IsActive = (id: string) => boolean;
const fields = {
	...getTableColumns(session),
	lastAssistant: sql<number | null>`(
 select m.id from copilot_message m
 where m.session_id=copilot_session.id and m.role='assistant'
 order by m.id desc limit 1)`,
	running: sql<boolean>`coalesce((
 select m.status='running' from copilot_message m
 where m.session_id=copilot_session.id and m.role='assistant'
 order by m.id desc limit 1),false)`,
	latestTurnId: sql<string | null>`(
 select t.id from search_turn t
 where t.owner_id=copilot_session.owner_id and t.root_turn_id=coalesce(copilot_session.search_root_id,(
 select prev.root_turn_id from copilot_message m
 cross join lateral jsonb_array_elements(m.searches) with ordinality as ref(item,pos)
 join search_turn prev on prev.id=ref.item->>'turnId' and prev.owner_id=copilot_session.owner_id
 where m.session_id=copilot_session.id order by m.id desc,ref.pos desc limit 1))
 and not exists(select from search_turn n where n.parent_turn_id=t.id) limit 1)`,
	roots: sql<string[]>`array(
 select distinct t.root_turn_id from copilot_message m
 cross join lateral jsonb_array_elements(m.searches) s
 join search_turn t on t.id=s->>'turnId' and t.owner_id=copilot_session.owner_id
 where m.session_id=copilot_session.id)`,
};

export async function recoverOrphanedCopilotRuns(
	actor: Actor,
	sessionId: string,
	isActiveRun: IsActive,
	messageId?: number,
) {
	assertModuleEnabled("copilot");
	if (isActiveRun(sessionId)) return;
	await db
		.update(message)
		.set({
			status: "failed",
			text: sql`coalesce(nullif(trim(${message.text}),''),'连接已重置，这一轮未能完成，请重试')`,
			activities: sql`(select jsonb_agg(case when a->>'state'='running' then a || '{"state":"failed"}'::jsonb else a end) from jsonb_array_elements(${message.activities}) a)`,
			searches: sql`(select jsonb_agg(case when s->>'status'='running' then s || '{"status":"failed"}'::jsonb else s end) from jsonb_array_elements(${message.searches}) s)`,
		})
		.where(
			and(
				eq(message.sessionId, sessionId),
				eq(message.role, "assistant"),
				eq(message.status, "running"),
				messageId ? eq(message.id, messageId) : undefined,
				sql`exists(select from ${session} where ${owned(actor, sessionId)})`,
			),
		);
}

export async function listCopilotSessions(
	actor: Actor,
	isActiveRun: IsActive = () => false,
) {
	assertModuleEnabled("copilot");
	const rows = await withCorpusSnapshot({ account: actor.id }, (store) =>
		store
			.select(fields)
			.from(session)
			.where(eq(session.ownerId, actor.id))
			.orderBy(desc(session.updatedAt), desc(session.id)),
	);
	const orphaned = rows.filter((row) => row.running && !isActiveRun(row.id));
	for (const row of orphaned)
		await recoverOrphanedCopilotRuns(
			actor,
			row.id,
			isActiveRun,
			row.lastAssistant ?? undefined,
		);
	return rows.map((row) =>
		summary({ ...row, running: row.running && isActiveRun(row.id) }),
	);
}

export async function loadCopilotSession(
	actor: Actor,
	sessionId: string,
	isActiveRun: IsActive = () => false,
): Promise<CopilotSessionDetail | null> {
	assertModuleEnabled("copilot");
	const read = () =>
		withCorpusSnapshot({ account: actor.id }, async (store) => {
			const [row] = await store
				.select(fields)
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
	const detail = await read();
	if (detail?.running && !isActiveRun(sessionId)) {
		await recoverOrphanedCopilotRuns(
			actor,
			sessionId,
			isActiveRun,
			detail.messages.findLast((m) => m.role === "assistant")?.id,
		);
		return read();
	}
	return detail;
}

export class CopilotConflict extends Error {
	constructor() {
		super("这段对话还在回复中，请等待完成或先停止");
	}
}

export async function startCopilotAssistantTurn(
	actor: Actor,
	sessionId: string,
	{ userText, searchRootId }: { userText: string; searchRootId?: string },
) {
	assertModuleEnabled("copilot");
	const root = await ownedRoot(actor, searchRootId);
	return db.transaction(async (tx) => {
		const [row] = await tx
			.update(session)
			.set({
				updatedAt: sql`clock_timestamp()`,
				title: sql`coalesce(nullif(${session.title}, ''),${titleOf(userText)})`,
				searchRootId: sql`coalesce(${root},${session.searchRootId})`,
			})
			.where(owned(actor, sessionId))
			.returning({ id: session.id });
		if (!row) throw new Error("找不到这段对话");
		const [user, assistant] = await tx
			.insert(message)
			.values([
				{
					sessionId,
					role: "user",
					text: userText,
					status: "done",
					searches: root ? [{ turnId: root, title: "" }] : null,
				},
				{
					sessionId,
					role: "assistant",
					text: "",
					activities: [],
					searches: [],
					status: "running",
				},
			])
			.onConflictDoNothing()
			.returning({ id: message.id });
		if (!user || !assistant) throw new CopilotConflict();
		return { userMessageId: user.id, assistantMessageId: assistant.id };
	});
}

type Progress = Pick<
	typeof message.$inferSelect,
	"text" | "activities" | "searches"
> & { searchRootId?: string };
type Final = Progress & {
	status: "done" | "stopped" | "failed";
	proposal: CopilotStoredProposal | null;
};

async function saveAssistant(
	actor: Actor,
	sessionId: string,
	messageId: number,
	{ searchRootId, ...patch }: Progress | Final,
) {
	assertModuleEnabled("copilot");
	const root = await ownedRoot(
		actor,
		searchRootId ?? patch.searches?.at(-1)?.turnId,
		true,
	);
	await db.transaction(async (tx) => {
		const [row] = await tx
			.update(session)
			.set({
				updatedAt: sql`clock_timestamp()`,
				searchRootId: sql`coalesce(${root},${session.searchRootId})`,
			})
			.where(owned(actor, sessionId))
			.returning({ id: session.id });
		if (!row) throw new Error("找不到这段对话");
		const [saved] = await tx
			.update(message)
			.set(patch)
			.where(
				and(
					eq(message.sessionId, sessionId),
					eq(message.id, messageId),
					eq(message.role, "assistant"),
					eq(message.status, "running"),
				),
			)
			.returning({ id: message.id });
		if (!saved) throw new Error("这轮对话已经结束");
	});
}

export function updateCopilotAssistantProgress(
	actor: Actor,
	sessionId: string,
	messageId: number,
	input: Progress,
) {
	return saveAssistant(actor, sessionId, messageId, input);
}
export function finishCopilotAssistantTurn(
	actor: Actor,
	sessionId: string,
	messageId: number,
	input: Final,
) {
	return saveAssistant(actor, sessionId, messageId, input);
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
		searchRootId ?? input.searches?.at(-1)?.turnId,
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
					? sql`coalesce(${root}, ${session.searchRootId})`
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
