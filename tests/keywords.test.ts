import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
	addKeyword,
	applyKeywordDrafts,
	conditionsOfKeywords,
	type Keywords,
	keywordLimit,
	NO_KEYWORDS,
} from "#/kernel/search/keywords";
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
	for (const field of ["company", "department", "school"] as const) {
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

describe("框 → 条件表", () => {
	test("做过什么每个词一条必须主张；公司、部门、学校各一条，词之间满足其一", () => {
		const conditions = conditionsOfKeywords(
			k({
				what: ["推荐", "机器学习"],
				company: ["字节", "快手"],
				department: ["推荐平台部"],
				school: ["浙大"],
			}),
		);
		assert.deepEqual(conditions, [
			claim("推荐"),
			claim("机器学习"),
			experience({ company: ["字节", "快手"] }),
			experience({ department: ["推荐平台部"] }),
			person("school", "浙大"),
		]);
		assert.equal(
			labelsInSentence(conditions),
			"推荐、机器学习、字节 或 快手、推荐平台部、学校 · 浙大",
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
