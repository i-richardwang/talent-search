import "@tanstack/react-start/server-only";
import { z } from "zod";
import { defineQuery } from "#/capabilities/registry";
import { createTurn } from "#/capabilities/search/turn-store";
import {
	readSearchTurn,
	TURN_PEOPLE_MAX,
	turnIdSchema,
} from "#/capabilities/search/turns";
import { stepTitle } from "#/kernel/search/trace";
import { type CopilotSearch, SEARCH_TITLE_MAX } from "#/kernel/workspace-ops";
import { profileConfigured } from "#/platform/ai/router";
import { processTurn } from "./runner";

const ASK_PEOPLE_DEFAULT = 15;
const NAME_MIN = 2;

/**
 * 替用户发起一次 AI 搜索。搜索理解只拿到这一句需求本身：对话、页面上下文与
 * 候选人名字都不交过去；调用方把当前看得到的人名作为 withheld 传入，需求里
 * 出现这些名字就拒绝，而不是悄悄删掉。
 */
export function askSearch(withheld: readonly string[] = []) {
	const names = [
		...new Set(
			withheld.map((n) => n.trim()).filter((n) => n.length >= NAME_MIN),
		),
	];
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
		description: `用一句话需求替用户发起搜索，和在搜索页输入一句话一样：会理解需求、定条件、必要时查看经历，可能要几十秒。query 只写对人的要求（经历、技能、公司、行业、年限等），不要写具体人名，也不要复述对话。要在某次搜索基础上补充或修改需求，传 fromTurnId，query 只写这次补充的话。返回这次搜索的 turnId、url、条件、理解说明、命中总人数和排在前面的人（默认 ${ASK_PEOPLE_DEFAULT} 人）。status 为 failed 时看 fault。`,
		input: z.object({
			query: z.string().trim().min(1).max(1000),
			fromTurnId: turnIdSchema.optional(),
			limit: z.int().min(1).max(TURN_PEOPLE_MAX).optional(),
		}),
		run: async (
			actor,
			{ query, fromTurnId, limit },
			{ signal, progress, artifact },
		) => {
			if (names.some((name) => query.includes(name)))
				throw new Error("搜索需求里不要带具体的人名，只写对人的要求");
			const { turnId, attempt } = await createTurn(
				actor.id,
				{ kind: "sentence", text: query },
				fromTurnId,
			);
			artifact?.("search", {
				turnId,
				title: query.slice(0, SEARCH_TITLE_MAX),
				status: "running",
			} satisfies CopilotSearch);
			if (attempt)
				await processTurn(turnId, attempt, {
					signal,
					onStep: (step) => {
						const { action, keyword } = stepTitle(step);
						progress?.(keyword ? `${action}：${keyword}` : action);
					},
				});
			signal?.throwIfAborted();
			const out = await readSearchTurn(
				actor,
				turnId,
				limit ?? ASK_PEOPLE_DEFAULT,
			);
			artifact?.("search", {
				turnId: out.turnId,
				status: out.status === "failed" ? "failed" : "ready",
				title: out.title.slice(0, SEARCH_TITLE_MAX),
			} satisfies CopilotSearch);
			return out;
		},
		audit: [
			{
				kind: "view-people",
				people: (out) => out.people.map((p) => p.personId),
				tokenOnly: true,
			},
		],
	});
}
