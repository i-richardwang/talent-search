import "@tanstack/react-start/server-only";
import { z } from "zod";
import { defineQuery } from "#/capabilities/registry";
import { ROUTE_NOTE } from "#/capabilities/search/people";
import { createTurn } from "#/capabilities/search/turn-store";
import {
	loadSearchTurn,
	ROSTER_NOTE,
	readSearchTurn,
	TOTAL_NOTE,
	TURN_PEOPLE_MAX,
	turnIdSchema,
} from "#/capabilities/search/turns";
import { stepTitle } from "#/kernel/search/trace";
import { type CopilotSearch, SEARCH_TITLE_MAX } from "#/kernel/workspace-ops";
import { profileConfigured } from "#/platform/ai/router";
import { launchCompile } from "./runner";
import { verifyTurn } from "./verify";

const ASK_PEOPLE_DEFAULT = 15;
/** 核验只占用这么久：到点就交付已确认的人，余下的计入没看完，不让用户在对话里干等。 */
const VERIFY_BUDGET_MS = 30_000;

/** 只有助手能交来本轮签发的原话引用。搜索者看原词，理解与核验按搜索链里的保护范围取值。 */
export function askSearch(
	verifyBudgetMs: number = VERIFY_BUDGET_MS,
	bindings?: (query: string) => ReadonlyMap<string, string>,
) {
	return defineQuery({
		id: "search.ask",
		toolName: "ask_search",
		module: "core",
		privacy: "workspace",
		channels: ["copilot", "mcp"],
		activity: "按需求搜人",
		readOnly: false,
		serial: true,
		prerequisite: () =>
			profileConfigured("understanding") ? null : "AI 搜索还没开通",
		description: (_actor, channel) =>
			`用一句话需求替用户发起搜索，和在搜索页输入一句话一样：先按条件圈出候选人，再在限定时间内读最可能符合的人的经历。${TOTAL_NOTE}${ROSTER_NOTE}query 只写对人的要求（经历、技能、公司、行业、年限等），不要复述对话。要在某次搜索基础上补充或修改需求，传 fromTurnId，query 只写这次补充的话。返回这次搜索的 turnId、${channel === "mcp" ? "url、" : ""}条件、理解说明、名单总人数和排在前面的人（默认 ${ASK_PEOPLE_DEFAULT} 人）及其命中的经历片段，${ROUTE_NOTE}。status 为 failed 时看 fault。`,
		input: z.object({
			query: z.string().trim().min(1).max(1000),
			fromTurnId: turnIdSchema.optional(),
			limit: z.int().min(1).max(TURN_PEOPLE_MAX).optional(),
		}),
		run: async (
			actor,
			{ query: sentence, fromTurnId, limit },
			{ signal, progress, artifact, origin },
		) => {
			const terms = bindings?.(sentence);
			const query = terms?.size
				? sentence.replace(/\[\[M[1-9]\d*\]\]/g, (ref) => terms.get(ref) ?? ref)
				: sentence;
			const { turnId, compile } = await createTurn(
				actor.id,
				{ kind: "sentence", text: query },
				origin,
				fromTurnId,
				terms && [...terms.values()],
			);
			artifact?.("search", {
				turnId,
				title: query.slice(0, SEARCH_TITLE_MAX),
				status: "running",
			} satisfies CopilotSearch);
			const ready =
				compile &&
				(await launchCompile(compile, {
					signal,
					onStep: (step) => {
						const { action, keyword } = stepTitle(step);
						progress?.(keyword ? `${action}：${keyword}` : action);
					},
				}));
			signal?.throwIfAborted();
			const size = limit ?? ASK_PEOPLE_DEFAULT;
			artifact?.("search", {
				turnId,
				status: ready ? "ready" : "failed",
				title: query.slice(0, SEARCH_TITLE_MAX),
			} satisfies CopilotSearch);
			const { result, needsFrontier } = await loadSearchTurn(
				actor,
				turnId,
				size,
			);
			if (!needsFrontier || !profileConfigured("assess")) return result;
			const budget = new AbortController();
			const timer = setTimeout(() => budget.abort(), verifyBudgetMs);
			const within = signal
				? AbortSignal.any([signal, budget.signal])
				: budget.signal;
			try {
				let lastDone: number | undefined;
				await verifyTurn(
					actor.id,
					turnId,
					{ mode: "frontier" },
					{
						signal: within,
						onProgress: ({ done, total }) => {
							if (done !== lastDone)
								progress?.(`核验候选人经历（${done}/${total}）`);
							lastDone = done;
						},
					},
				);
			} catch {
				// 核验没做完不影响交付：已确认的人照样列出，其余计入没看完。
			} finally {
				clearTimeout(timer);
			}
			signal?.throwIfAborted();
			return readSearchTurn(actor, turnId, size);
		},
		audit: [
			{
				kind: "view-people",
				people: (out) =>
					"people" in out ? out.people.map((p) => p.personId) : [],
				tokenOnly: true,
			},
		],
	});
}
