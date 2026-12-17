import "@tanstack/react-start/server-only";
import { z } from "zod";
import { personLists } from "#/capabilities/sourcing/lists";
import { listIdSchema, personIdSchema } from "#/kernel/sourcing-list";
import { withReadSnapshot } from "#/platform/db/snapshot";
import { moduleEnabled } from "#/platform/runtime/deployment";
import { defineQuery } from "../registry";
import { cardOf, searchPersonCards } from "./cards";
import { personDetail } from "./data";

const FIND_LIMIT = 15;
const TOUCHES_SHOWN = 10;

export const findPeople = defineQuery({
	id: "people.find",
	toolName: "find_people",
	module: "core",
	privacy: "workspace",
	channels: ["copilot", "mcp"],
	activity: "查人",
	description: (actor) => {
		const fields = [
			"personId",
			"姓名",
			...(actor.abilities["pool:read"]
				? ["人才类型", "现任或最近职位", "跟进人", "求职意向", "下次跟进日"]
				: ["现任职位"]),
		];
		return `按姓名、工号、公司、部门或岗位查人，用来把对话里提到的人确定到唯一的 personId。最多返回 15 条：${fields.join("、")}。同名时按职位区分，仍分不清就问用户，不要猜。`;
	},
	input: z.object({
		q: z.string().trim().min(1).max(64),
		limit: z.int().min(1).max(FIND_LIMIT).optional(),
	}),
	run: async (actor, { q, limit }) => {
		const rows = await withReadSnapshot({ account: actor.id }, (c) =>
			searchPersonCards(c, q, limit ?? FIND_LIMIT),
		);
		return {
			people: rows.map((row) =>
				cardOf(row, { pool: actor.abilities["pool:read"] }),
			),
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

export const getPersonProfile = defineQuery({
	id: "people.profile",
	toolName: "get_person_profile",
	module: "core",
	privacy: "workspace",
	channels: ["copilot", "mcp"],
	activity: "查看人员资料",
	description: (actor) => {
		const parts = [
			"职业经历",
			"教育",
			...(actor.abilities["pool:read"]
				? [
						"面试记录摘要",
						"最近的联系记录（含 touchId 与能否修改）",
						"跟进人与保护期状态",
					]
				: []),
			...(actor.abilities["list:read"] ? ["所在寻访清单及阶段备注"] : []),
		];
		return `读取一个人的完整资料：${parts.join("、")}。每次读取都会记入访问日志。`;
	},
	input: z.object({ personId: personIdSchema }),
	run: async (actor, { personId }) => {
		const detail = await personDetail({ account: actor.id }, personId);
		if (!detail) throw new Error("找不到这位人员");
		const poolVisible = actor.abilities["pool:read"];
		const listVisible = actor.abilities["list:read"];
		const members = listVisible
			? (await personLists(actor.id, detail.person.personId)).members
			: [];
		const {
			empId: _,
			talentType,
			touchIntent,
			lastTouchedAt,
			nextFollowUpAt,
			recentCompany,
			recentTitle,
			...basePerson
		} = detail.person;
		const person = poolVisible
			? {
					...basePerson,
					talentType,
					touchIntent,
					lastTouchedAt,
					nextFollowUpAt,
					recentCompany,
					recentTitle,
				}
			: basePerson;
		return {
			person,
			timeline: detail.timeline.map((e) => ({
				kind: e.kind,
				startDate: e.startDate,
				endDate: e.endDate,
				company: e.company,
				department: e.department,
				title: e.title,
				level: e.level,
				description: e.description,
				skills: e.skills.map((s) => s.text),
			})),
			educations: detail.educations,
			...(poolVisible
				? {
						owner: detail.owner,
						interviews: detail.interviews.map(({ rounds, ...process }) => ({
							...process,
							rounds: rounds.map((r) => ({
								roundName: r.roundName,
								interviewedAt: r.interviewedAt,
								result: r.result,
								roundScore: r.roundScore,
								comment: r.comment,
							})),
						})),
						touches: detail.touches.slice(0, TOUCHES_SHOWN).map((t) => ({
							touchId: t.id,
							author: t.author,
							canEdit: t.canEdit,
							...t.touch,
						})),
					}
				: {}),
			...(listVisible
				? {
						lists: members.map((m) => ({
							listId: m.id,
							name: m.name,
							stage: m.stage,
							note: m.note,
							canRemove: m.canRemove,
						})),
					}
				: {}),
		};
	},
	audit: [{ kind: "view-people", people: (out) => [out.person.personId] }],
});

export const personPageInput = z.object({
	personId: personIdSchema,
	listId: listIdSchema.optional(),
});

/** 档案页：完整资料加上所在寻访清单与可加入的关联搜索；找不到或看不到时为空，不记访问。 */
export const personPage = defineQuery({
	id: "people.detail",
	module: "core",
	privacy: "workspace",
	channels: ["ui"],
	description:
		"打开一个人的档案页：完整资料、所在寻访清单与关联搜索里的匹配情况。从清单进入时带上 listId。",
	input: personPageInput,
	run: async (actor, { personId, listId }) => {
		const detail = await personDetail({ account: actor.id }, personId, listId);
		if (!detail) return null;
		return {
			...detail,
			lists: moduleEnabled("sourcing")
				? await personLists(actor.id, detail.person.personId)
				: { members: [], matches: [] },
		};
	},
	audit: [
		{
			kind: "view-people",
			people: (out) => (out ? [out.person.personId] : []),
		},
	],
});
