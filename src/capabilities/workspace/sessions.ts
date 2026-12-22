import "@tanstack/react-start/server-only";
import { and, desc, eq, getTableColumns, sql } from "drizzle-orm";
import { DomainError } from "#/kernel/errors";
import type {
	CopilotSessionDetail,
	CopilotSessionSummary,
	CopilotStoredMessage,
	CopilotStoredProposal,
} from "#/kernel/workspace-ops";
import type { Actor } from "#/platform/auth/access";
import { db } from "#/platform/db";
import {
	deleteRuns,
	type Finish,
	finishRun,
	RunCapExceeded,
	RunConflict,
	type RunRow,
	startRun,
} from "#/platform/db/run";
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
		throw new DomainError("找不到这次搜索");
	}
	return turn.root;
}

const COPILOT = "copilot";
/** 一个账号同时在回复中的对话上限。 */
export const COPILOT_ACTIVE_MAX = 3;
export const COPILOT_INTERRUPTED = "连接已重置，这一轮未能完成，请重试";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

const fields = {
	...getTableColumns(session),
	// 回复中与否只看运行：在跑且租约没过期。消息行上的状态是定稿前的占位，不拿来判断。
	running: sql<boolean>`exists(
 select from run r where r.kind=${COPILOT} and r.subject_id=copilot_session.id
 and r.status='running' and r.lease_until >= now())`,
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

/** 没有运行在跑、消息却还标着回复中：进程没了。读的时候按没有完成呈现，库里等下一次发消息时再改。 */
function settledView(
	stored: CopilotStoredMessage,
	running: boolean,
): CopilotStoredMessage {
	if (stored.status !== "running" || running) return stored;
	return {
		...stored,
		status: "failed",
		text: stored.text.trim() || COPILOT_INTERRUPTED,
		activities:
			stored.activities?.map((a) =>
				a.state === "running" ? { ...a, state: "failed" } : a,
			) ?? null,
		searches:
			stored.searches?.map((s) =>
				s.status === "running" ? { ...s, status: "failed" } : s,
			) ?? null,
	};
}

export async function listCopilotSessions(actor: Actor) {
	assertModuleEnabled("copilot");
	const rows = await withCorpusSnapshot({ account: actor.id }, (store) =>
		store
			.select(fields)
			.from(session)
			.where(eq(session.ownerId, actor.id))
			.orderBy(desc(session.updatedAt), desc(session.id)),
	);
	return rows.map(summary);
}

export async function loadCopilotSession(
	actor: Actor,
	sessionId: string,
): Promise<CopilotSessionDetail | null> {
	assertModuleEnabled("copilot");
	return withCorpusSnapshot({ account: actor.id }, async (store) => {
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
			messages: rows.map((m) =>
				settledView(
					{ ...m, createdAt: m.createdAt.toISOString() },
					row.running,
				),
			),
		};
	});
}

export class CopilotConflict extends DomainError {
	constructor() {
		super("这段对话还在回复中，请等待完成或先停止");
	}
}

export class CopilotBusy extends DomainError {
	constructor() {
		super(
			`同时在回复的对话最多 ${COPILOT_ACTIVE_MAX} 段，请等其中一段完成或先停止`,
		);
	}
}

/**
 * 发一句话：对话（没有就新建）、这句话、回复的占位与这次回复的运行在一个事务里写下。
 * 不会留下一条消息都没有的空对话；同一段对话已有回复在跑、或账号同时在跑的回复到了上限时什么都不写。
 */
export async function beginCopilotTurn(
	actor: Actor,
	{
		sessionId,
		userText,
		searchRootId,
	}: { sessionId?: string; userText: string; searchRootId?: string },
) {
	assertModuleEnabled("copilot");
	const root = await ownedRoot(actor, searchRootId);
	try {
		return await db.transaction(async (tx) => {
			const [row] = sessionId
				? await tx
						.update(session)
						.set({
							updatedAt: sql`clock_timestamp()`,
							title: sql`coalesce(nullif(${session.title}, ''),${titleOf(userText)})`,
							searchRootId: sql`coalesce(${root},${session.searchRootId})`,
						})
						.where(owned(actor, sessionId))
						.returning({ id: session.id })
				: await tx
						.insert(session)
						.values({
							ownerId: actor.id,
							title: titleOf(userText),
							searchRootId: root,
						})
						.returning({ id: session.id });
			if (!row) throw new DomainError("找不到这段对话");
			const run = await startRun(
				{
					kind: COPILOT,
					subjectId: row.id,
					ownerId: actor.id,
					maxActivePerOwner: COPILOT_ACTIVE_MAX,
				},
				tx,
			);
			// 运行登记成功说明没有回复在跑：还标着回复中的消息是上次进程没了留下的，这里改记。
			await tx
				.update(message)
				.set({
					status: "failed",
					text: sql`coalesce(nullif(trim(${message.text}),''),${COPILOT_INTERRUPTED})`,
					activities: sql`(select jsonb_agg(case when a->>'state'='running' then a || '{"state":"failed"}'::jsonb else a end) from jsonb_array_elements(${message.activities}) a)`,
					searches: sql`(select jsonb_agg(case when s->>'status'='running' then s || '{"status":"failed"}'::jsonb else s end) from jsonb_array_elements(${message.searches}) s)`,
				})
				.where(
					and(eq(message.sessionId, row.id), eq(message.status, "running")),
				);
			const [user, assistant] = await tx
				.insert(message)
				.values([
					{
						sessionId: row.id,
						role: "user",
						text: userText,
						status: "done",
						searches: root ? [{ turnId: root, title: "" }] : null,
					},
					{
						sessionId: row.id,
						role: "assistant",
						text: "",
						activities: [],
						searches: [],
						status: "running",
					},
				])
				.returning({ id: message.id });
			if (!user || !assistant) throw new Error("未能保存消息");
			const [saved] = await tx
				.select(fields)
				.from(session)
				.where(eq(session.id, row.id));
			if (!saved) throw new Error("未能保存对话");
			return {
				session: summary(saved),
				userMessageId: user.id,
				assistantMessageId: assistant.id,
				run,
			};
		});
	} catch (error) {
		if (error instanceof RunConflict) throw new CopilotConflict();
		if (error instanceof RunCapExceeded) throw new CopilotBusy();
		throw error;
	}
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
	tx: Tx,
	actor: Actor,
	sessionId: string,
	messageId: number,
	root: string | null,
	patch: Omit<Progress | Final, "searchRootId">,
) {
	const [row] = await tx
		.update(session)
		.set({
			updatedAt: sql`clock_timestamp()`,
			searchRootId: sql`coalesce(${root},${session.searchRootId})`,
		})
		.where(owned(actor, sessionId))
		.returning({ id: session.id });
	if (!row) throw new DomainError("找不到这段对话");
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
	if (!saved) throw new DomainError("这轮对话已经结束");
}

const rootOfProgress = (actor: Actor, { searchRootId, searches }: Progress) =>
	ownedRoot(actor, searchRootId ?? searches?.at(-1)?.turnId, true);

/** 回复途中存一份进度：进程中途没了，已经出来的正文、步骤与发起的搜索不丢。 */
export async function saveCopilotProgress(
	actor: Actor,
	sessionId: string,
	messageId: number,
	{ searchRootId, ...patch }: Progress,
) {
	assertModuleEnabled("copilot");
	const root = await rootOfProgress(actor, { searchRootId, ...patch });
	await db.transaction((tx) =>
		saveAssistant(tx, actor, sessionId, messageId, root, patch),
	);
}

/** 回复定稿与运行的结束状态一个事务写下；terminal 是结束事件带给订阅方的内容。 */
export async function finishCopilotTurn(
	actor: Actor,
	run: Pick<RunRow, "id" | "subjectId">,
	messageId: number,
	{ searchRootId, ...final }: Final,
	terminal: Pick<Finish, "error" | "payload">,
) {
	assertModuleEnabled("copilot");
	const root = await rootOfProgress(actor, { searchRootId, ...final });
	return finishRun(run.id, {
		...terminal,
		status: final.status,
		result: { messageId },
		compact: true,
		within: (tx) =>
			saveAssistant(tx, actor, run.subjectId, messageId, root, final),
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
		if (!row) throw new DomainError("找不到这段对话");
		const [saved] = await tx
			.insert(message)
			.values({ ...input, sessionId })
			.returning({ id: message.id });
		if (!saved) throw new Error("未能保存消息");
		return saved.id;
	});
}

export async function deleteCopilotSession(actor: Actor, sessionId: string) {
	assertModuleEnabled("copilot");
	return db.transaction(async (tx) => {
		const deleted = await tx
			.delete(session)
			.where(owned(actor, sessionId))
			.returning({ id: session.id });
		if (deleted.length === 0) return false;
		await deleteRuns(COPILOT, [sessionId], tx);
		return true;
	});
}
