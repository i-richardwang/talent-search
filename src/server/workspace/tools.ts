import "@tanstack/react-start/server-only";
import { z } from "zod";
import { db, pool } from "#/db";
import { PERSON_ROLE, roleMatches } from "#/db/person-role";
import { withReadSnapshot } from "#/db/snapshot";
import type { Ability } from "#/lib/auth";
import { candidateFilters, followFilter, intentFilter } from "#/lib/candidates";
import { followUpFilters } from "#/lib/follow-ups";
import { type PersonRole, roleLine } from "#/lib/person-status";
import {
	LIST_STATUSES,
	listIdSchema,
	memberFilter,
	memberStageSchema,
	personIdSchema,
} from "#/lib/sourcing-list";
import { escapeLike } from "#/lib/sql";
import {
	addKeyword,
	conditionsOfKeywords,
	KEYWORD_FIELDS,
	KEYWORD_LABEL,
	type KeywordField,
	type Keywords,
	keywordTitle,
	NO_KEYWORDS,
} from "#/search/keywords";
import { searchAs } from "#/search/search";
import type { Actor } from "../access";
import { recordPeople, recordSearch } from "../audit";
import { candidateBoard } from "../candidates";
import { personDetail } from "../data";
import { followUps } from "../follow-ups";
import { assigneesFor } from "../person-owners";
import { listBoard, listLists, personLists } from "../sourcing-lists";

const FIND_LIMIT = 15;
const SEARCH_LIMIT = 30;
const EVIDENCE_SHOWN = 3;
const TOUCHES_SHOWN = 10;

export type ToolBody = Record<string, unknown>;

export type WorkspaceTool = {
	name: string;
	description: string;
	ability?: Ability;
	input: z.ZodObject;
	run: (actor: Actor, input: Record<string, unknown>) => Promise<ToolBody>;
};

type ToolDefinition = Omit<WorkspaceTool, "description"> & {
	description: string | ((actor: Actor) => string);
};

function defineTool<S extends z.ZodObject>(spec: {
	name: string;
	description: string | ((actor: Actor) => string);
	ability?: Ability;
	input: S;
	run: (actor: Actor, input: z.output<S>) => Promise<ToolBody>;
}): ToolDefinition {
	return {
		name: spec.name,
		description: spec.description,
		ability: spec.ability,
		input: spec.input,
		run: (actor, raw) => spec.run(actor, spec.input.parse(raw)),
	};
}

/** 外部令牌拿到非空人员名单前须先写成访问审计；网页会话的列表不单独记。 */
async function auditListed(actor: Actor, personIds: readonly string[]) {
	if (actor.auth.kind !== "token" || personIds.length === 0) return;
	await recordPeople(pool, {
		action: "view",
		userId: actor.id,
		personIds,
	});
}

type CardRow = PersonRole & {
	personId: string;
	name: string;
	ownerName: string;
	touchIntent: string | null;
	nextFollowUpAt: string | null;
};

const card = (row: CardRow, { pool }: { pool: boolean }) => ({
	personId: row.personId,
	name: row.name,
	role: roleLine(row),
	...(pool
		? {
				talentType: row.talentType,
				ownerName: row.ownerName || null,
				touchIntent: row.touchIntent,
				nextFollowUpAt: row.nextFollowUpAt,
			}
		: {}),
});

const findPeople = defineTool({
	name: "find_people",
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
		const rows = await withReadSnapshot({ account: actor.id }, async (c) => {
			const pattern = `%${escapeLike(q)}%`;
			const { rows } = await c.query<CardRow>(
				`select p.person_id as "personId",p.name,${PERSON_ROLE},p.owner_name as "ownerName",
				 p.touch_intent as "touchIntent",p.next_follow_up_at::text as "nextFollowUpAt"
				 from person_card p where p.name ilike $1 or p.emp_id=$2 or ${roleMatches("$1")}
				 order by (p.name=$2 or p.emp_id=$2) desc,(p.name ilike $1) desc,p.name,p.person_id limit $3`,
				[pattern, q, limit ?? FIND_LIMIT],
			);
			return rows;
		});
		await auditListed(
			actor,
			rows.map((row) => row.personId),
		);
		return {
			people: rows.map((row) =>
				card(row, { pool: actor.abilities["pool:read"] }),
			),
		};
	},
});

const getPersonProfile = defineTool({
	name: "get_person_profile",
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
		await recordPeople(pool, {
			action: "view",
			userId: actor.id,
			personIds: [detail.person.personId],
		});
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
});

const keywordInput = z.array(z.string().trim().min(1)).max(10).optional();

function keywordsOf(
	input: Partial<Record<KeywordField, string[]>> & { minMonths?: number },
) {
	let keywords: Keywords = {
		...NO_KEYWORDS,
		minMonths: input.minMonths ?? null,
	};
	for (const field of KEYWORD_FIELDS)
		for (const value of input[field] ?? []) {
			const next = addKeyword(keywords, field, value);
			if (next === null)
				throw new Error(
					`「${value}」不能作为${KEYWORD_LABEL[field]}搜索词，或搜索词太多`,
				);
			keywords = { ...keywords, [field]: next };
		}
	return keywords;
}

const searchTalent = defineTool({
	name: "search_talent",
	description:
		"按关键词搜人（同一类填多个词表示都要有）：what 是经历或技能，company、department、school 是公司、部门、学校名，minMonths 是相关经历最少月数。只做字面检索，不理解长句。返回命中总数与排在前面的人及其命中的经历片段。",
	input: z.object({
		what: keywordInput,
		company: keywordInput,
		department: keywordInput,
		school: keywordInput,
		minMonths: z.int().min(1).max(600).optional(),
		limit: z.int().min(1).max(SEARCH_LIMIT).optional(),
	}),
	run: async (actor, input) => {
		const keywords = keywordsOf(input);
		const conditions = conditionsOfKeywords(keywords);
		if (conditions.length === 0) throw new Error("请至少给一个搜索词");
		await recordSearch(db, actor.id, keywordTitle(keywords));
		const outcome = await searchAs(
			actor.id,
			{ conditions },
			{},
			input.limit ?? SEARCH_LIMIT,
		);
		const people = outcome.results.map((r) => ({
			...card(r.person, { pool: actor.abilities["pool:read"] }),
			evidence:
				"evidence" in r
					? r.evidence.slice(0, EVIDENCE_SHOWN).map((e) => ({
							company: e.company,
							department: e.department,
							title: e.title,
							startDate: e.startDate,
							endDate: e.endDate,
							phrase: e.phrase,
						}))
					: [],
		}));
		await auditListed(
			actor,
			people.map((p) => p.personId),
		);
		return { total: outcome.total, people };
	},
});

const listSourcingLists = defineTool({
	name: "list_sourcing_lists",
	description:
		"列出我能看到的寻访清单：listId、名称、简介、状态（active 进行中 / archived 已归档）、可见范围、人数、关联的搜索，以及我能否加人、移人。",
	ability: "list:read",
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
});

const getSourcingList = defineTool({
	name: "get_sourcing_list",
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
	ability: "list:read",
	input: z.object({
		listId: listIdSchema,
		q: z.string().max(64).optional(),
		stage: memberStageSchema.optional(),
		intent: intentFilter.optional(),
		follow: followFilter.optional(),
		page: z.int().positive().optional(),
	}),
	run: async (actor, { listId, page, ...filter }) => {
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
		if (!board) throw new Error("找不到这份清单");
		const { list, table } = board;
		await auditListed(
			actor,
			table.rows.map((m) => m.personId),
		);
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
				...card(m, { pool: poolVisible }),
				stage: m.stage,
				note: m.note,
				...(poolVisible ? { lastTouchedAt: m.lastTouchedAt } : {}),
			})),
		};
	},
});

const listCandidates = defineTool({
	name: "list_candidates",
	description:
		"按条件浏览外部人才库：可按关键词（姓名、公司岗位、跟进人或最近联系纪要）、求职意向（含「未触达」）、跟进日期（due 已到期 / week 一周内 / unset 未约）、跟进人（unassigned 未分配 / mine 我负责 / 具体 userId）筛选并排序翻页（每页 50 人）。",
	ability: "pool:read",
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
		if (board.list.tab !== "members") throw new Error("外部人才库加载失败");
		const { table } = board.list;
		await auditListed(
			actor,
			table.rows.map((r) => r.personId),
		);
		return {
			total: table.total,
			page: table.page,
			pages: table.pages,
			...(actor.abilities["pool:operate"]
				? { pendingImports: board.pendingImports }
				: {}),
			candidates: table.rows.map((r) => ({
				...card(r, { pool: true }),
				lastTouchedAt: r.lastTouchedAt,
				latestNotes: r.latestNotes,
			})),
		};
	},
});

const listFollowUps = defineTool({
	name: "list_follow_ups",
	description: (actor) =>
		`读取我的跟进队列：view=due 是已到下次跟进日、该我联系的人；view=owned 是我负责跟进的全部候选人。每页 50 人，带最近一次联系的纪要${actor.abilities["list:read"] ? "与所在清单" : ""}。`,
	ability: "pool:operate",
	input: followUpFilters.extend({
		q: z.string().max(64).optional(),
		page: z.int().positive().optional(),
	}),
	run: async (actor, { page, ...query }) => {
		const { owns, table } = await followUps(actor.id, {
			...query,
			page: page ?? 1,
		});
		await auditListed(
			actor,
			table.rows.map((r) => r.personId),
		);
		const listVisible = actor.abilities["list:read"];
		return {
			owns,
			page: table.page,
			pages: table.pages,
			total: table.total,
			people: table.rows.map((r) => ({
				...card(r, { pool: true }),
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
});

const listAssignees = defineTool({
	name: "list_assignees",
	description:
		"列出可以接手外部候选人跟进的同事（userId 与显示名），用来把「转给小赵」这类说法确定到具体账号。",
	ability: "pool:operate",
	input: z.object({}),
	run: async (actor) => ({ people: await assigneesFor(actor.id) }),
});

const READ_TOOLS: readonly ToolDefinition[] = [
	findPeople,
	getPersonProfile,
	searchTalent,
	listSourcingLists,
	getSourcingList,
	listCandidates,
	listFollowUps,
	listAssignees,
];

export function readToolsFor(actor: Actor): WorkspaceTool[] {
	return READ_TOOLS.filter(
		(tool) => !tool.ability || actor.abilities[tool.ability],
	).map((tool) => ({
		...tool,
		description:
			typeof tool.description === "function"
				? tool.description(actor)
				: tool.description,
	}));
}
