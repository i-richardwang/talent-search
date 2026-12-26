import "@tanstack/react-start/server-only";
import { and, desc, eq, getTableColumns, inArray, sql } from "drizzle-orm";
import { DomainError } from "#/kernel/errors";
import type { RecentSession } from "#/kernel/history";
import {
	type CopilotResume,
	type CopilotSessionDetail,
	type CopilotSessionSummary,
	type CopilotStoredMessage,
	type CopilotStreamEvent,
	copilotEventOf,
	foldCopilotEvents,
	interruptReply,
	type SettledReply,
} from "#/kernel/workspace-ops";
import type { Actor } from "#/platform/auth/access";
import { db } from "#/platform/db";
import {
	deleteRuns,
	expireStale,
	finishRun,
	latestRun,
	RunCapExceeded,
	RunConflict,
	type RunRow,
	type RunStore,
	readRunEvents,
	releaseRuns,
	startRun,
	wasInterrupted,
} from "#/platform/db/run";
import {
	copilotMessage as message,
	searchTurn,
	copilotSession as session,
} from "#/platform/db/schema";
import { type DbExecutor, withCorpusSnapshot } from "#/platform/db/snapshot";
import { assertModuleEnabled } from "#/platform/runtime/deployment";
import { anchorSources, mergeDraft } from "./proposals";
import { renderReferences, visibleMessages, visiblePeople } from "./references";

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
	latestTurnId = searchRootId,
	running = false,
}: typeof session.$inferSelect & {
	latestTurnId?: string | null;
	running?: boolean;
}): CopilotSessionSummary => ({
	id,
	title,
	searchRootId,
	createdAt: createdAt.toISOString(),
	latestTurnId,
	running,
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

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

const fields = {
	...getTableColumns(session),
	// 回复中与否只看运行：在跑且租约没过期。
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
};

/** 上一次回复没人收尾进程就没了：消息没有落下，从它留下的事件里折叠出来。 */
async function interruptedReply(
	store: RunStore,
	sessionId: string,
	last: Pick<CopilotStoredMessage, "role"> | undefined,
): Promise<(SettledReply & { startedAt: string }) | null> {
	if (last?.role !== "user") return null;
	const run = await latestRun(COPILOT, sessionId, store);
	if (!run || !wasInterrupted(run)) return null;
	const events = await readRunEvents(run.id, 0, store);
	const reply = foldCopilotEvents(
		events.flatMap((e) => copilotEventOf(e) ?? []),
	);
	return { ...interruptReply(reply), startedAt: run.startedAt };
}

function storedMessage({
	refs,
	createdAt,
	...row
}: typeof message.$inferSelect): CopilotStoredMessage {
	return {
		...row,
		...(refs?.length && { refs }),
		createdAt: createdAt.toISOString(),
	};
}

export async function visibleCopilotEvent(
	actor: Actor,
	event: CopilotStreamEvent,
): Promise<CopilotStreamEvent> {
	if (event.type === "text" && event.refs?.length)
		return renderReferences(
			event,
			await visiblePeople(
				actor,
				event.refs.map((r) => r.personId),
			),
		);
	if (event.type !== "settled") return event;
	assertModuleEnabled("copilot");
	// 结束事件写入后，卡片可能已确认，重连时只用当前账号仍可见的最新定稿。
	const current = await readCopilotMessage(
		actor,
		event.message.sessionId,
		event.message.id,
	);
	return current ? { ...event, message: current } : { type: "interrupted" };
}

export async function readCopilotMessage(
	actor: Actor,
	sessionId: string,
	messageId: number,
) {
	assertModuleEnabled("copilot");
	return withCorpusSnapshot({ account: actor.id }, async (store) => {
		const rows = await store
			.select()
			.from(message)
			.where(and(eq(message.sessionId, sessionId), eq(message.id, messageId)));
		const [current] = await visibleMessages(store, rows.map(storedMessage));
		return current;
	});
}

/** 历史列表里的对话；读取范围由调用方的快照限定在本人。 */
export function recentSessions(
	store: DbExecutor,
	ids: string[],
): Promise<RecentSession[]> {
	return store
		.select({
			sessionId: session.id,
			title: session.title,
			running: fields.running,
			latestTurnId: fields.latestTurnId,
			ageSeconds: sql<number>`greatest(0, extract(epoch from now() - ${session.updatedAt}))::int`,
			at: sql<string>`to_char(${session.updatedAt}, 'YYYY-MM-DD HH24:MI')`,
		})
		.from(session)
		.where(inArray(session.id, ids));
}

/** 一段对话的消息，正在进行的回复另由 activeRun 指出。只读：没人收尾的回复在这里补成一条消息呈现，下次发话时才落库。 */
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
		const messages = rows.map(storedMessage);
		const last = messages.at(-1);
		const run = row.running ? await latestRun(COPILOT, sessionId, store) : null;
		const lost = run ? null : await interruptedReply(store, sessionId, last);
		if (last && lost) {
			const { startedAt: createdAt, ...reply } = lost;
			messages.push({
				...reply,
				id: -last.id,
				sessionId,
				role: "assistant",
				createdAt,
			});
		}
		return {
			...summary(row),
			activeRun: run && { id: run.id, startedAt: run.startedAt },
			messages: await visibleMessages(store, messages),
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
 * 发一句话：对话（没有就新建）、这句话与这次回复的运行在一个事务里写下，回复本身到定稿时才成为消息。
 * 上一次回复没人收尾的，先把它留下的内容补记成没完成的消息。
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
			// 先锁运行再锁对话，与定稿同序；改记为中断以后，原来的持有方就不能再定稿了。
			if (sessionId) await expireStale(tx, COPILOT, sessionId);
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
			const [last] = await tx
				.select({ role: message.role })
				.from(message)
				.where(eq(message.sessionId, row.id))
				.orderBy(desc(message.id))
				.limit(1);
			const lost = await interruptedReply(tx, row.id, last);
			if (lost) await insertReply(tx, row.id, lost, new Date(lost.startedAt));
			const run = await startRun(
				{
					kind: COPILOT,
					subjectId: row.id,
					ownerId: actor.id,
					maxActivePerOwner: COPILOT_ACTIVE_MAX,
				},
				tx,
			);
			const [user] = await tx
				.insert(message)
				.values({
					sessionId: row.id,
					role: "user",
					text: userText,
					searches: root ? [{ turnId: root, title: "" }] : null,
				})
				.returning({ id: message.id });
			if (!user) throw new Error("未能保存消息");
			const [saved] = await tx
				.select(fields)
				.from(session)
				.where(eq(session.id, row.id));
			if (!saved) throw new Error("未能保存对话");
			return { session: summary(saved), run, userMessageId: user.id };
		});
	} catch (error) {
		if (error instanceof RunConflict) throw new CopilotConflict();
		if (error instanceof RunCapExceeded) throw new CopilotBusy();
		throw error;
	}
}

async function insertReply(
	tx: Tx,
	sessionId: string,
	{ status, text, refs, activities, searches, proposal }: SettledReply,
	createdAt?: Date,
): Promise<CopilotStoredMessage> {
	const [row] = await tx
		.insert(message)
		.values({
			sessionId,
			role: "assistant",
			status,
			text,
			refs,
			activities,
			searches,
			proposal,
			createdAt,
		})
		.returning();
	if (!row) throw new Error("未能保存回复");
	return storedMessage(row);
}

/** 回复途中发起的搜索立刻挂到这段对话名下，历史里才不会先冒出一条独立的搜索。 */
export async function attachCopilotSearch(
	actor: Actor,
	sessionId: string,
	turnId: string,
): Promise<void> {
	const root = await ownedRoot(actor, turnId, true);
	if (root)
		await db
			.update(session)
			.set({ searchRootId: root })
			.where(owned(actor, sessionId));
}

/** 回复定稿：助手的消息与运行的结束状态一个事务写下，结束事件带着刚落库的这条消息。 */
export function finishCopilotTurn(
	actor: Actor,
	run: Pick<RunRow, "id" | "subjectId">,
	reply: SettledReply,
	error: string | null = null,
	input?: { userMessageId: number; resume?: CopilotResume },
): Promise<boolean> {
	assertModuleEnabled("copilot");
	return finishRun(run.id, {
		status: reply.status,
		error,
		compact: true,
		within: async (tx) => {
			const [row] = await tx
				.update(session)
				.set({ updatedAt: sql`clock_timestamp()` })
				.where(owned(actor, run.subjectId))
				.returning({ id: session.id });
			if (!row) throw new DomainError("找不到这段对话");
			let proposal = input
				? anchorSources(reply.proposal, input.userMessageId)
				: reply.proposal;
			if (input?.resume && reply.status === "done") {
				// 原卡与提交入口锁同一行，续办和确认并发时只可能有一个版本生效。
				const original = and(
					eq(message.id, input.resume.messageId),
					eq(message.sessionId, row.id),
					eq(message.role, "assistant"),
				);
				const [card] = await tx
					.select({ proposal: message.proposal })
					.from(message)
					.where(original)
					.for("update");
				if (!card?.proposal || !proposal)
					throw new DomainError("原提议已更新，请刷新对话");
				proposal = mergeDraft(card.proposal, input.resume, proposal);
				if (proposal)
					proposal.originId = card.proposal.originId ?? input.resume.messageId;
				await tx.update(message).set({ proposal: null }).where(original);
			}
			const settled: CopilotStreamEvent = {
				type: "settled",
				...(input?.resume && { replacedMessageId: input.resume.messageId }),
				message: await insertReply(tx, run.subjectId, { ...reply, proposal }),
			};
			return { payload: settled };
		},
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
	const deletedRuns = await db.transaction(async (tx) => {
		const deleted = await tx
			.delete(session)
			.where(owned(actor, sessionId))
			.returning({ id: session.id });
		if (deleted.length === 0) return null;
		return deleteRuns(COPILOT, [sessionId], tx);
	});
	if (deletedRuns === null) return false;
	releaseRuns(deletedRuns);
	return true;
}
