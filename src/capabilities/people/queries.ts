import "@tanstack/react-start/server-only";
import { z } from "zod";
import {
	personListMatches,
	personListMemberships,
} from "#/capabilities/sourcing/lists";
import { DomainError } from "#/kernel/errors";
import { roleLine } from "#/kernel/person-status";
import { employeeNumber } from "#/kernel/pii-mention";
import { listIdSchema, personIdSchema } from "#/kernel/sourcing-list";
import { COPILOT_CANDIDATES_MAX } from "#/kernel/workspace-ops";
import type { Actor } from "#/platform/auth/access";
import { withReadSnapshot } from "#/platform/db/snapshot";
import {
	assertModuleEnabled,
	moduleEnabled,
} from "#/platform/runtime/deployment";
import { defineQuery } from "../registry";
import { cardOf, findPersonCards } from "./cards";
import { personDetailIn } from "./data";

const TOUCHES_SHOWN = 10;

export async function lookupCandidates(actor: Actor, q: string) {
	assertModuleEnabled("copilot");
	const [first, ...terms] = employeeNumber(q) ? [q] : q.trim().split(/\s+/);
	if (!first) return { people: [], total: 0, hasMore: false };
	const { rows, total, hasMore } = await withReadSnapshot(
		{ account: actor.id },
		(c) => findPersonCards(c, first, COPILOT_CANDIDATES_MAX, { terms }),
	);
	return {
		people: rows.map((row) => ({
			personId: row.personId,
			name: row.name,
			role: roleLine(row),
		})),
		total,
		hasMore,
	};
}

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
		return `按姓名、工号、公司、部门或岗位查人，用来把对话里提到的人确定到唯一的 personId。最多返回 ${COPILOT_CANDIDATES_MAX} 条：${fields.join("、")}。可同时给 company（最近公司）、role（岗位或部门）缩小范围。total 为总数，hasMore 为真时名单不全，不能据此断定人选。同名时仍分不清就问用户，不要猜。`;
	},
	input: z.object({
		q: z.string().trim().min(1).max(64),
		company: z.string().trim().min(1).max(64).optional(),
		role: z.string().trim().min(1).max(64).optional(),
		limit: z.int().min(1).max(COPILOT_CANDIDATES_MAX).optional(),
	}),
	run: async (actor, { q, limit, company, role }) => {
		const { rows, total, hasMore } = await withReadSnapshot(
			{ account: actor.id },
			(c) =>
				findPersonCards(c, q, limit ?? COPILOT_CANDIDATES_MAX, {
					company,
					role,
				}),
		);
		return {
			total,
			hasMore,
			people: rows.map((row) => cardOf(row, actor)),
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
	run: async (actor, { personId }, { origin }) => {
		const poolVisible = actor.abilities["pool:read"];
		const listVisible = actor.abilities["list:read"];
		const found = await withReadSnapshot({ account: actor.id }, async (c) => {
			const detail = await personDetailIn(c, personId, {
				pool: poolVisible,
				includeAuthorId: origin.channel === "copilot",
			});
			return (
				detail && {
					detail,
					members: listVisible
						? await personListMemberships(c, actor.id, detail.person.personId)
						: [],
				}
			);
		});
		if (!found) throw new DomainError("找不到这位人员");
		const { detail, members } = found;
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
							...(t.authorId ? { authorId: t.authorId } : {}),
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

/** 档案页：完整资料加上所在寻访清单与可加入的关联搜索；找不到或看不到时为空，不记访问。同一天重复打开只记一次。 */
export const personPage = defineQuery({
	id: "people.detail",
	module: "core",
	privacy: "workspace",
	channels: ["ui"],
	description:
		"打开一个人的档案页：完整资料、所在寻访清单与关联搜索里的匹配情况。从清单进入时带上 listId。",
	input: personPageInput,
	run: async (actor, { personId, listId }) => {
		const lists = moduleEnabled("sourcing");
		const found = await withReadSnapshot({ account: actor.id }, async (c) => {
			const detail = await personDetailIn(c, personId, {
				listId,
				pool: actor.abilities["pool:read"],
			});
			return (
				detail && {
					detail,
					members: lists
						? await personListMemberships(c, actor.id, detail.person.personId)
						: [],
				}
			);
		});
		if (!found) return null;
		return {
			...found.detail,
			lists: {
				members: found.members,
				matches: lists
					? await personListMatches(actor.id, found.detail.person.personId)
					: [],
			},
		};
	},
	audit: [
		{
			kind: "view-resource",
			action: "view",
			resource: (out) =>
				out && {
					type: "person",
					id: out.person.personId,
					people: [out.person.personId],
				},
		},
	],
});
