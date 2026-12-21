import "@tanstack/react-start/server-only";
import { z } from "zod";
import { followFilter, intentFilter } from "#/kernel/candidates";
import { DomainError } from "#/kernel/errors";
import {
	LIST_STATUSES,
	listIdSchema,
	memberFilter,
	memberStageSchema,
} from "#/kernel/sourcing-list";
import { withReadSnapshot } from "#/platform/db/snapshot";
import { cardOf } from "../people/cards";
import { defineQuery } from "../registry";
import { listBoard, listLists } from "./lists";

export const listSourcingLists = defineQuery({
	id: "sourcing.lists",
	toolName: "list_sourcing_lists",
	module: "sourcing",
	ability: "list:read",
	privacy: "workspace",
	channels: ["copilot", "mcp"],
	activity: "查看寻访清单",
	description:
		"列出我能看到的寻访清单：listId、名称、简介、状态（active 进行中 / archived 已归档）、可见范围、人数、关联的搜索，以及我能否加人、移人。",
	input: z.object({ status: z.enum(LIST_STATUSES).optional() }),
	run: async (actor, { status }) => {
		const lists = (await listLists(actor.id)).filter(
			(l) => !status || l.status === status,
		);
		const sizes = lists.length
			? await withReadSnapshot({ account: actor.id }, async (c) => {
					const { rows } = await c.query<{ id: string; n: number }>(
						`select m.list_id as id,count(*)::int as n from sourcing_list_member m
						 join person_card p using(person_id) where m.list_id=any($1) group by m.list_id`,
						[lists.map((l) => l.id)],
					);
					return new Map(rows.map((r) => [r.id, r.n]));
				})
			: new Map<string, number>();
		return {
			lists: lists.map((l) => ({
				listId: l.id,
				name: l.name,
				brief: l.brief,
				status: l.status,
				visibility: l.visibility,
				orgPath: l.orgPath,
				isOwner: l.isOwner,
				canEditMembers: l.canEditMembers,
				canRemoveMembers: l.canRemoveMembers,
				search: l.title || null,
				members: sizes.get(l.id) ?? 0,
			})),
		};
	},
	audit: "none",
});

const boardInput = z.object({
	listId: listIdSchema,
	q: z.string().max(64).optional(),
	stage: memberStageSchema.optional(),
	page: z.int().positive().optional(),
});
/** 求职意向与跟进日期属于外部人才库，账号不能查看外部人才库时连筛选项也不出现。 */
const poolBoardInput = boardInput.extend({
	intent: intentFilter.optional(),
	follow: followFilter.optional(),
});

export const getSourcingList = defineQuery({
	id: "sourcing.list",
	toolName: "get_sourcing_list",
	module: "sourcing",
	ability: "list:read",
	privacy: "workspace",
	channels: ["copilot", "mcp"],
	activity: "查看清单成员",
	description: (actor) => {
		const filters = [
			"关键词",
			"阶段",
			...(actor.abilities["pool:read"]
				? ["求职意向", "跟进日期（due 已到期 / week 一周内 / unset 未约）"]
				: []),
		];
		return `读取一份寻访清单的成员，可按${filters.join("、")}筛选并翻页（每页 50 人）。`;
	},
	input: (actor) =>
		actor.abilities["pool:read"] ? poolBoardInput : boardInput,
	run: async (
		actor,
		{ listId, page, ...filter }: z.output<typeof poolBoardInput>,
	) => {
		const poolVisible = actor.abilities["pool:read"];
		const board = await listBoard(
			actor.id,
			listId,
			memberFilter.parse({
				q: filter.q ?? "",
				stage: filter.stage,
				...(poolVisible
					? { intent: filter.intent, follow: filter.follow }
					: {}),
			}),
			page ?? 1,
		);
		if (!board) throw new DomainError("找不到这份清单");
		const { list, table } = board;
		return {
			list: {
				listId: list.id,
				name: list.name,
				brief: list.brief,
				status: list.status,
				visibility: list.visibility,
				members: list.members,
				canEditMembers: list.canEditMembers,
				canRemoveMembers: list.canRemoveMembers,
			},
			page: table.page,
			pages: table.pages,
			total: table.total,
			members: table.rows.map((m) => ({
				...cardOf(m, { pool: poolVisible }),
				stage: m.stage,
				note: m.note,
				...(poolVisible ? { lastTouchedAt: m.lastTouchedAt } : {}),
			})),
		};
	},
	audit: [
		{
			kind: "view-people",
			people: (out) => out.members.map((m) => m.personId),
			tokenOnly: true,
		},
	],
});
