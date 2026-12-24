import "@tanstack/react-start/server-only";
import { z } from "zod";
import { DomainError } from "#/kernel/errors";
import { overflowText } from "#/kernel/search/empty";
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
import { peopleOf, ROUTE_NOTE } from "./people";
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
			if ("problem" in next)
				throw new DomainError(
					`「${value}」不能作为${KEYWORD_LABEL[field]}搜索词，或搜索词太多`,
				);
			keywords = { ...keywords, [field]: next.values };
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
	description: `按关键词搜人：what 是经历或技能，填几个就要几个都有；company、industry、department、school 是公司、行业、部门、学校名，同一类填多个时满足任一即可，不同类之间都要满足；minMonths 是相关经历最少月数。company 与 industry 只看公司外的经历，department 只看公司内的任职；industry 按公司登记的主营行业找，名称要与人才库里的写法一致，拿不准先用 discover_catalog 查 experience 的 main_industries。只做字面检索，不理解长句。返回总人数与排在前面的人及其命中的经历片段，${ROUTE_NOTE}。人太多列不出名单时报错并说明原因，不等于没有这样的人。`,
	input: z.object({
		what: keywordInput,
		company: keywordInput,
		industry: keywordInput,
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
		if (outcome.order === "unlisted")
			throw new DomainError(overflowText(outcome.overflow));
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
		"查看人才库的分布与写法，只返回人数统计，不返回具体的人，很快。不带 relation 时返回各目录视图的行数与评级、状态记录的覆盖概况；带 relation 与 column 时返回有限取值列（如职级、学历、名企圈、公司性质）每个取值的人数；公司、部门、学校名在 match 里写要找的名字，返回包含它的总人数，以及至少两个人写过的写法与各自人数；查评级或状态的取值时在 stream 里写记录流名。适合在搜人之前确认取值与写法。",
	input: discoverInput,
	run: (actor, input) =>
		discover(
			{ account: actor.id },
			{ ...input, match: normalizeMatch(input.match) },
		),
	audit: "none",
});
