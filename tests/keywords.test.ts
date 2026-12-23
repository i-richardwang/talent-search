import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
	addKeyword,
	addKeywords,
	applyKeywordDrafts,
	conditionsOfKeywords,
	type Keywords,
	keywordLimit,
	NO_KEYWORDS,
	separated,
	splitKeywords,
} from "#/kernel/search/keywords";
import { predicateSchema } from "#/kernel/search/predicate";
import { CONDITION_MAX, labelsInSentence } from "#/kernel/search/query";
import { claim, experience, person } from "./conditions";

const k = (over: Partial<Keywords>): Keywords => ({ ...NO_KEYWORDS, ...over });
const add = (
	keywords: Keywords,
	field: Parameters<typeof addKeyword>[1],
	input: string,
	room = CONDITION_MAX,
) => addKeyword(keywords, field, input, room);

test("名称与经历词分别校验，长名称和单字名称都收", () => {
	for (const field of [
		"company",
		"industry",
		"department",
		"school",
	] as const) {
		const name = "合成星海智能系统与跨区域企业服务技术研究开发有限公司";
		assert.deepEqual(add(NO_KEYWORDS, field, name), [name]);
		assert.deepEqual(add(NO_KEYWORDS, field, "甲"), ["甲"]);
	}
	assert.equal(add(NO_KEYWORDS, "what", "甲"), null);
	const full = k({ what: Array.from({ length: 12 }, (_, i) => `能力${i}`) });
	assert.equal(keywordLimit(full, "company", CONDITION_MAX), 0);
	assert.equal(add(full, "company", "合成公司"), null);
	const names = k({ company: Array.from({ length: 8 }, (_, i) => `公司${i}`) });
	assert.equal(add(names, "company", "合成公司")?.length, 9);
});

test("收下的名称存成条件一定不超长：全是要转义的字符也一样，再长一个字就不收", () => {
	for (const field of ["company", "department", "school"] as const) {
		const longest = "%".repeat(99);
		assert.deepEqual(add(NO_KEYWORDS, field, longest), [longest]);
		assert.equal(add(NO_KEYWORDS, field, `${longest}_`), null);
		const [condition] = conditionsOfKeywords(k({ [field]: [longest] }));
		assert.ok(predicateSchema.safeParse(condition?.predicate).success);
	}
});

test("能填多少看这次搜索还剩几条", () => {
	const one = k({ what: ["推荐算法"] });
	assert.equal(keywordLimit(one, "what", 2), 2);
	assert.equal(add(one, "company", "合成公司", 1), null);
	assert.deepEqual(add(one, "company", "合成公司", 2), ["合成公司"]);
	assert.equal(keywordLimit(NO_KEYWORDS, "what", 0), 0);
});

test("关键词草稿区分无改动与无法接纳，不能提交时丢弃输入", () => {
	const initial = k({ what: ["推荐算法"] });
	assert.equal(add(initial, "what", "  "), initial.what);
	assert.equal(add(initial, "what", " 推荐算法 "), initial.what);
	assert.equal(add(initial, "what", "能".repeat(25)), null);
	assert.equal(add(initial, "company", "名".repeat(201)), null);
	const drafted = k({ what: Array.from({ length: 12 }, (_, i) => `能力${i}`) });
	assert.equal(add(drafted, "what", "能力0"), drafted.what);
	assert.equal(add(drafted, "what", "额外能力"), null);
});

test("所有框的草稿一起提交，未确认的词同样占用条件容量", () => {
	const initial = k({ what: Array.from({ length: 10 }, (_, i) => `能力${i}`) });
	const accepted = applyKeywordDrafts(
		initial,
		{ what: "推荐算法", company: "合成公司" },
		CONDITION_MAX,
	);
	assert.ok(accepted);
	assert.equal(accepted.what.length, 11);
	assert.deepEqual(accepted.company, ["合成公司"]);
	assert.equal(conditionsOfKeywords(accepted).length, CONDITION_MAX);
	assert.equal(
		applyKeywordDrafts(
			initial,
			{ what: "推荐算法", company: "合成公司", school: "合成学校" },
			CONDITION_MAX,
		),
		null,
	);
	assert.equal(
		applyKeywordDrafts(initial, { company: "名".repeat(201) }, CONDITION_MAX),
		null,
	);
	assert.deepEqual(initial.company, []);
});

describe("一次写下几个词", () => {
	test("按顿号、逗号与换行拆开，去掉重复和空的；英文词组里的空格不拆", () => {
		assert.deepEqual(
			splitKeywords("算法、定价，外卖,Product Manager\r\n算法\n\n 增长 、"),
			["算法", "定价", "外卖", "Product Manager", "增长"],
		);
		assert.deepEqual(splitKeywords(" 、，\n"), []);
	});

	test("几个词一起加进来，已有的不重复占位；没有新词时原样不动", () => {
		const k1 = k({ what: ["算法"] });
		assert.deepEqual(addKeywords(k1, "what", "算法、定价、外卖", 3), {
			values: ["算法", "定价", "外卖"],
		});
		const same = addKeywords(k1, "what", "算法，算法", 3);
		assert.ok("values" in same);
		assert.equal(same.values, k1.what);
	});

	test("有一个不合规或放不下，就一个都不加，并说清是哪里不行", () => {
		const problem = (text: string, room = CONDITION_MAX, field = "what") => {
			const added = addKeywords(
				k({ what: ["算法"] }),
				field as "what" | "company",
				text,
				room,
			);
			return "problem" in added ? added.problem : null;
		};
		assert.equal(
			problem("定价、甲、外卖"),
			"「甲」太短，至少 2 个字。这几个词都没有加上。",
		);
		assert.match(problem(`定价、${"能".repeat(25)}`) ?? "", /太长.*都没有加上/);
		assert.equal(problem("甲"), "「甲」太短，至少 2 个字。");
		assert.equal(
			problem("定价、外卖、增长", 3),
			"还能再加 2 个，这里有 3 个，这几个词都没有加上。",
		);
		assert.equal(problem("定价", 1), "最多 1 个，请先移除一个。");
		assert.equal(
			problem("甲辰、乙巳", 1, "company"),
			"搜索条件已满，请先移除一条。",
		);
	});

	test("还没回车的草稿同样拆开；其中一个不行就整份不收", () => {
		assert.deepEqual(
			applyKeywordDrafts(
				NO_KEYWORDS,
				{ what: "算法、定价", department: "增长组，定价组" },
				CONDITION_MAX,
			),
			k({ what: ["算法", "定价"], department: ["增长组", "定价组"] }),
		);
		assert.equal(
			applyKeywordDrafts(NO_KEYWORDS, { what: "算法、价" }, CONDITION_MAX),
			null,
		);
	});

	test("行业只能从建议里选：手写的不论几个都不收，整份草稿也不能提交；已经选上的不算新写的", () => {
		const picked = k({ industry: ["外卖"] });
		for (const text of ["电商", "电商、物流", "外卖、电商"])
			assert.deepEqual(addKeywords(picked, "industry", text, CONDITION_MAX), {
				problem: "行业要从建议里逐个选。",
			});
		assert.deepEqual(addKeywords(picked, "industry", "外卖", CONDITION_MAX), {
			values: ["外卖"],
		});
		assert.deepEqual(add(picked, "industry", "电商"), ["外卖", "电商"]);
		assert.equal(
			applyKeywordDrafts(
				NO_KEYWORDS,
				{ what: "算法", industry: "虚构行业" },
				CONDITION_MAX,
			),
			null,
		);
	});

	test("粘进来的是不是一列词，看原文里有没有换行或分隔符，不看去重后剩几个", () => {
		for (const text of ["算法\n算法", "\n定价", "定价\r\n", "算法、定价"])
			assert.ok(separated(text), JSON.stringify(text));
		for (const text of ["算法", "Product Manager", ""])
			assert.ok(!separated(text), JSON.stringify(text));
	});

	test("点选的建议原样加，名称里带逗号也不拆", () => {
		assert.deepEqual(add(NO_KEYWORDS, "company", "Synthetic Foods, Inc."), [
			"Synthetic Foods, Inc.",
		]);
	});
});

describe("框 → 条件表", () => {
	test("做过什么每个词一条必须主张；公司、行业、部门、学校各一条，词之间满足其一", () => {
		const conditions = conditionsOfKeywords(
			k({
				what: ["推荐", "机器学习"],
				company: ["字节", "快手"],
				industry: ["外卖", "电商"],
				department: ["推荐平台部"],
				school: ["浙大"],
			}),
		);
		assert.deepEqual(conditions, [
			claim("推荐"),
			claim("机器学习"),
			experience({ company: ["字节", "快手"] }),
			experience({ industry: ["外卖", "电商"] }),
			experience({ department: ["推荐平台部"] }),
			person("school", "浙大"),
		]);
		assert.equal(
			labelsInSentence(conditions),
			"推荐、机器学习、字节 或 快手、行业 · 外卖 或 电商、推荐平台部、学校 · 浙大",
		);
	});

	test("年限加在做过什么的每一条上，各自累计；没有做过什么就不起作用", () => {
		assert.deepEqual(
			conditionsOfKeywords(k({ what: ["推荐", "搜索"], minMonths: 36 })),
			[claim("推荐", { minMonths: 36 }), claim("搜索", { minMonths: 36 })],
		);
		assert.deepEqual(
			conditionsOfKeywords(k({ company: ["字节"], minMonths: 36 })),
			[experience({ company: ["字节"] })],
		);
	});

	test("什么都没填就是一条条件都没有", () => {
		assert.deepEqual(conditionsOfKeywords(NO_KEYWORDS), []);
	});
});
