import "@tanstack/react-start/server-only";
import { z } from "zod";
import { DomainError } from "#/kernel/errors";
import { type AttemptFault, FAULT_COPY } from "#/kernel/search/attempt-fault";
import { unlistedText } from "#/kernel/search/empty";
import type { SearchFilters } from "#/kernel/search/params";
import { activeConditions, labelsInSentence } from "#/kernel/search/query";
import type { Actor } from "#/platform/auth/access";
import { withCorpusSnapshot } from "#/platform/db/snapshot";
import { defineQuery } from "../registry";
import { personMatch } from "./execute";
import { peopleOf, ROUTE_NOTE } from "./people";
import { search } from "./search";
import { listRecent, loadThread, ownTurn } from "./turn-store";

export const TURN_PEOPLE_DEFAULT = 20;
export const TURN_PEOPLE_MAX = 30;
const RECENT_DEFAULT = 10;
const RECENT_MAX = 20;

export const turnIdSchema = z.string().trim().min(1).max(64);

export const searchUrl = (turnId: string) => `/s/${turnId}`;

/** 名单口径对助手与外部令牌的统一说明。 */
export const ROSTER_NOTE =
	"people 与 total 只包含已确认留在名单的人。unread 是去留未定的人数，大于 0 时不能断言没有合适人选，可在搜索页继续搜索。remaining 包含 unread 及只差加分项的人，只有加分项未完成时名单已确定，排序仍可能更新。ready 只表示条件已整理好。每人的 verification.status：fit 符合，borderline 有出入；仅加分项需要核验时，pending 表示尚未读完，neutral 表示未命中加分项。claims 提供逐条结论、分数、原文摘录 quote 与理由 reason。";

/** 名单出不来、条件还没整理出来与没有人分开说。 */
export const TOTAL_NOTE =
	"没有 total 和 people 时不能说成没有这样的人：有 problem 表示这次搜索没有执行或名单列不出来（如没有条件、条件已停用、依赖未开放模块或人太多），按 problem 原样说明；没有 problem 是条件还没整理出来，看 status；";

const faultText = (fault: AttemptFault) =>
	`${FAULT_COPY[fault].title}。${FAULT_COPY[fault].hint}`;

/**
 * 读取本人的一次搜索：条件、理解说明、进度与排在前面的人。只认发起人本人，
 * 管理员也读不到别人的搜索；结果按搜索链发起人的数据范围检索。
 */
export async function loadSearchTurn(
	actor: Actor,
	turnId: string,
	limit: number,
) {
	const chain = await loadThread(actor.id, turnId);
	const turn = chain?.find((t) => t.id === turnId);
	const head = chain?.[0];
	if (!turn || !head) throw new DomainError("找不到这次搜索");
	const conditions = activeConditions(turn.spec);
	const outcome = turn.spec
		? await search(turn.spec, head.id, {}, limit)
		: null;
	const result = {
		turnId,
		url: searchUrl(turnId),
		title: head.title ?? labelsInSentence(conditions),
		status: turn.fault ? "failed" : turn.settled ? "ready" : "working",
		...(turn.fault ? { fault: faultText(turn.fault) } : {}),
		conditions: conditions.map((c) => ({
			conditionId: c.id,
			label: c.label,
			mode: c.mode,
		})),
		notes: turn.notes?.says || null,
		verifiable: outcome?.order === "evidence" && outcome.verifiable,
		...(outcome?.order === "unlisted"
			? { problem: unlistedText(outcome.reason) }
			: outcome && {
					total: outcome.total,
					...(outcome.order === "evidence" && {
						unread: outcome.unread,
						remaining: outcome.remaining,
					}),
					people: peopleOf(outcome, actor, limit),
				}),
	};
	return {
		result,
		needsFrontier: outcome?.order === "evidence" && outcome.frontierUnread > 0,
	};
}

export async function readSearchTurn(
	actor: Actor,
	turnId: string,
	limit: number,
) {
	return (await loadSearchTurn(actor, turnId, limit)).result;
}

/** 本人某次搜索里单独一个人的结论与依据；不是本人的搜索，或他已不在名单中时为 null。 */
export function matchInTurn(
	ownerId: string,
	turnId: string,
	filters: SearchFilters,
	personId: string,
) {
	return withCorpusSnapshot({ account: ownerId }, async (store) => {
		const turn = await ownTurn(store, ownerId, turnId);
		return turn?.spec ? personMatch(store, turn.spec, filters, personId) : null;
	});
}

/** 页面打开着的人不在当前加载的名单里时单独取他；看的是单个人，与打开档案记同一条查看，同一天只留一条。 */
export const readPersonMatch = defineQuery({
	id: "search.person-match",
	module: "core",
	privacy: "workspace",
	channels: ["ui"],
	description:
		"单独读取一个人在我的某次搜索里的核验结论与依据；不是我的搜索，或他已不在名单中时为空。",
	input: z.object({
		turnId: z.string(),
		filters: z.custom<SearchFilters>(),
		personId: z.string(),
	}),
	run: (actor, { turnId, filters, personId }) =>
		matchInTurn(actor.id, turnId, filters, personId),
	audit: [
		{
			kind: "view-resource",
			action: "view",
			resource: (out) =>
				out && {
					type: "person",
					id: out.verification.personId,
					people: [out.verification.personId],
				},
		},
	],
});

export const listRecentSearches = defineQuery({
	id: "search.recent",
	toolName: "list_recent_searches",
	module: "core",
	privacy: "workspace",
	channels: ["copilot", "mcp"],
	activity: "查看最近的搜索",
	description:
		"列出我最近的搜索（每条一次搜索的最新一轮）：turnId、标题（一句话需求或关键词）、状态（working 还在整理条件 / ready 条件已整理好 / failed 没有完成）与时间。要看某次搜索的结果，用 get_search_turn。",
	input: z.object({ limit: z.int().min(1).max(RECENT_MAX).optional() }),
	run: async (actor, { limit }) => {
		const rows = await listRecent(actor.id, limit ?? RECENT_DEFAULT);
		return {
			searches: rows.map((row) => ({
				turnId: row.turnId,
				url: searchUrl(row.turnId),
				title: row.title || labelsInSentence(activeConditions(row.spec)),
				status: row.status ?? "ready",
				at: row.at,
			})),
		};
	},
	audit: "none",
});

export const getSearchTurn = defineQuery({
	id: "search.turn.read",
	toolName: "get_search_turn",
	module: "core",
	privacy: "workspace",
	channels: ["copilot", "mcp"],
	activity: "查看搜索结果",
	description: (_actor, channel) =>
		`读取我的一次搜索：搜索条件（mode 为 must 必须满足、boost 越符合越靠前、exclude 排除）、对需求的理解说明、状态（working 还在整理条件，结果可能还会变 / ready 条件已整理好 / failed 没有完成，看 fault）、名单总人数 total 和排在前面的人（默认 ${TURN_PEOPLE_DEFAULT} 人，最多 ${TURN_PEOPLE_MAX} 人）及其命中的经历片段，${ROUTE_NOTE}。${TOTAL_NOTE}需要核验经历的搜索，${ROSTER_NOTE}只能读自己发起的搜索${channel === "mcp" ? "；url 可以交给用户打开完整结果" : ""}。`,
	input: z.object({
		turnId: turnIdSchema,
		limit: z.int().min(1).max(TURN_PEOPLE_MAX).optional(),
	}),
	run: (actor, { turnId, limit }) =>
		readSearchTurn(actor, turnId, limit ?? TURN_PEOPLE_DEFAULT),
	audit: [
		{
			kind: "view-people",
			people: (out) =>
				"people" in out ? out.people.map((p) => p.personId) : [],
			tokenOnly: true,
		},
	],
});
