import "@tanstack/react-start/server-only";
import { z } from "zod";
import { DomainError } from "#/kernel/errors";
import {
	addKeyword,
	conditionsOfKeywords,
	KEYWORD_FIELDS,
	KEYWORD_LABEL,
	type KeywordField,
	type Keywords,
	NO_KEYWORDS,
} from "#/kernel/search/keywords";
import { CONDITION_MAX, labelsInSentence } from "#/kernel/search/query";
import { defineQuery } from "../registry";
import { discover, discoverInput, normalizeMatch } from "./discover";
import { peopleOf } from "./people";
import { searchAs } from "./search";

const SEARCH_LIMIT = 30;

const keywordInput = z.array(z.string().trim().min(1)).max(10).optional();

function keywordsOf(
	input: Partial<Record<KeywordField, string[]>> & { minMonths?: number },
) {
	if (input.minMonths && !input.what?.length)
		throw new DomainError("最少月数说的是做相关经历多久，要和经历或技能一起填");
	let keywords: Keywords = {
		...NO_KEYWORDS,
		minMonths: input.minMonths ?? null,
	};
	for (const field of KEYWORD_FIELDS)
		for (const value of input[field] ?? []) {
			const next = addKeyword(keywords, field, value, CONDITION_MAX);
			if (next === null)
				throw new DomainError(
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
	activity: "按关键词搜人",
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
		if (conditions.length === 0) throw new DomainError("请至少给一个搜索词");
		const outcome = await searchAs(
			actor.id,
			{ conditions },
			{},
			input.limit ?? SEARCH_LIMIT,
		);
		return {
			total: outcome.total,
			people: peopleOf(outcome, actor, input.limit ?? SEARCH_LIMIT),
		};
	},
	audit: [
		{
			kind: "search",
			title: (input) =>
				labelsInSentence(conditionsOfKeywords(keywordsOf(input))),
		},
		{
			kind: "view-people",
			people: (out) => out.people.map((p) => p.personId),
			tokenOnly: true,
		},
	],
});

/** 目录分布只回人数统计与库内写法，不含任何人，按当前账号的查看范围计数。 */
export const discoverCatalog = defineQuery({
	id: "search.discover",
	toolName: "discover_catalog",
	module: "core",
	privacy: "blind",
	channels: ["copilot", "mcp"],
	activity: "查看人才库分布",
	description:
		"查看人才库的分布与写法，只返回人数统计，不返回具体的人，很快。不带 relation 时返回各目录视图的行数与评级、状态记录的覆盖概况；带 relation 与 column 时返回有限取值列（如职级、学历、名企圈、公司性质）每个取值的人数；公司、部门、学校名在 match 里写要找的名字，返回人才库里包含它的写法与人数；查评级或状态的取值时在 stream 里写记录流名。适合在搜人之前确认取值与写法。",
	input: discoverInput,
	run: (actor, input) =>
		discover(
			{ account: actor.id },
			{ ...input, match: normalizeMatch(input.match) },
		),
	audit: "none",
});
