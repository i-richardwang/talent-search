import "@tanstack/react-start/server-only";
import { z } from "zod";
import { candidateFilters } from "#/kernel/candidates";
import { DomainError } from "#/kernel/errors";
import { followUpFilters } from "#/kernel/follow-ups";
import { cardOf } from "../people/cards";
import { defineQuery } from "../registry";
import { candidateBoard } from "./candidates";
import { followUps } from "./follow-ups";
import { assigneesFor } from "./person-owners";

export const listCandidates = defineQuery({
	id: "pool.candidates",
	toolName: "list_candidates",
	module: "pool",
	ability: "pool:read",
	privacy: "workspace",
	channels: ["copilot", "mcp"],
	activity: "查看外部人才库",
	description:
		"按条件浏览外部人才库：可按关键词（姓名、公司岗位、跟进人或最近联系纪要）、求职意向（含「未触达」）、跟进日期（due 已到期 / week 一周内 / unset 未约）、跟进人（unassigned 未分配 / mine 我负责 / 具体 userId）筛选并排序翻页（每页 50 人）。",
	input: candidateFilters.omit({ pendingOnly: true }).extend({
		q: z.string().max(64).optional(),
		page: z.int().positive().optional(),
	}),
	run: async (actor, { page, ...query }) => {
		const board = await candidateBoard(actor.id, {
			...query,
			tab: "members",
			page: page ?? 1,
		});
		if (board.list.tab !== "members")
			throw new DomainError("外部人才库加载失败");
		const { table } = board.list;
		return {
			total: table.total,
			page: table.page,
			pages: table.pages,
			...(actor.abilities["pool:operate"]
				? { pendingImports: board.pendingImports }
				: {}),
			candidates: table.rows.map((r) => ({
				...cardOf(r, { pool: true }),
				lastTouchedAt: r.lastTouchedAt,
				latestNotes: r.latestNotes,
			})),
		};
	},
	audit: [
		{
			kind: "view-people",
			people: (out) => out.candidates.map((c) => c.personId),
			tokenOnly: true,
		},
	],
});

export const listFollowUps = defineQuery({
	id: "pool.follow-ups",
	toolName: "list_follow_ups",
	module: "pool",
	ability: "pool:followups:read",
	privacy: "workspace",
	channels: ["copilot", "mcp"],
	activity: "查看跟进队列",
	description: (actor) =>
		`读取我的跟进队列：view=due 是已到下次跟进日、该我联系的人；view=owned 是我负责跟进的全部候选人。每页 50 人，带最近一次联系的纪要${actor.abilities["list:read"] ? "与所在清单" : ""}。`,
	input: followUpFilters.extend({
		q: z.string().max(64).optional(),
		page: z.int().positive().optional(),
	}),
	run: async (actor, { page, ...query }) => {
		const { owns, table } = await followUps(actor.id, {
			...query,
			page: page ?? 1,
		});
		const listVisible = actor.abilities["list:read"];
		return {
			owns,
			page: table.page,
			pages: table.pages,
			total: table.total,
			people: table.rows.map((r) => ({
				...cardOf(r, { pool: true }),
				lastTouchedAt: r.lastTouchedAt,
				latestNotes: r.latestNotes,
				...(listVisible
					? {
							lists: r.lists.map((l) => ({
								listId: l.id,
								name: l.name,
								stage: l.stage,
							})),
						}
					: {}),
			})),
		};
	},
	audit: [
		{
			kind: "view-people",
			people: (out) => out.people.map((p) => p.personId),
			tokenOnly: true,
		},
	],
});

export const listAssignees = defineQuery({
	id: "pool.assignees",
	toolName: "list_assignees",
	module: "pool",
	ability: "pool:operate",
	privacy: "workspace",
	channels: ["copilot", "mcp"],
	activity: "查找可以接手跟进的同事",
	description:
		"列出可以接手外部候选人跟进的同事（userId 与显示名），用来把「转给小赵」这类说法确定到具体账号。",
	input: z.object({}),
	run: async (actor) => ({ people: await assigneesFor(actor.id) }),
	audit: "none",
});
