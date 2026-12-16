import "@tanstack/react-start/server-only";
import { z } from "zod";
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
import { cardOf } from "../people/cards";
import { defineQuery } from "../registry";

const SEARCH_LIMIT = 30;
const EVIDENCE_SHOWN = 3;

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

export const searchTalent = defineQuery({
	id: "search.keywords",
	toolName: "search_talent",
	module: "core",
	privacy: "workspace",
	channels: ["copilot", "mcp"],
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
		const conditions = conditionsOfKeywords(keywordsOf(input));
		if (conditions.length === 0) throw new Error("请至少给一个搜索词");
		const outcome = await searchAs(
			actor.id,
			{ conditions },
			{},
			input.limit ?? SEARCH_LIMIT,
		);
		return {
			total: outcome.total,
			people: outcome.results.map((r) => ({
				...cardOf(r.person, { pool: actor.abilities["pool:read"] }),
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
			})),
		};
	},
	audit: [
		{ kind: "search", title: (input) => keywordTitle(keywordsOf(input)) },
		{
			kind: "view-people",
			people: (out) => out.people.map((p) => p.personId),
			tokenOnly: true,
		},
	],
});
