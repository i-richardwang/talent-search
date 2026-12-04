import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { Extraction } from "#/corpus/extract";
import { PHRASING, phrasesOf, type RouteSource } from "#/corpus/route-texts";

const of = (row: Partial<RouteSource>, extraction: Extraction | null = null) =>
	Object.fromEntries(
		phrasesOf(
			{
				kind: "internal",
				unemployed: false,
				title: "",
				seqL1: "",
				seqL2: "",
				seqL3: "",
				description: "",
				...row,
			},
			extraction,
		).map((p) => [p.route, p.text]),
	);

describe("公司内一段任职一条", () => {
	test("序列和岗位连成一句：岗位名太空时，序列说清做的是哪一行", () => {
		assert.deepEqual(
			of({
				title: "算法工程师",
				seqL1: "技术",
				seqL2: "算法",
				seqL3: "推荐",
			}),
			{ role: "技术 · 算法 · 推荐｜算法工程师" },
		);
	});

	test("缺的那样不写，不留空的分隔", () => {
		assert.equal(of({ seqL1: "技术", seqL2: "算法" }).role, "技术 · 算法");
		assert.equal(of({ title: "算法工程师" }).role, "算法工程师");
	});

	test("空的 route 不出现，一行全空就没有 route", () => {
		assert.deepEqual(of({}), {});
	});
});

describe("外部的岗位", () => {
	test("岗位名原样一条；公司名只回答「在哪」，不进说法", () => {
		assert.deepEqual(of({ kind: "external", title: "推荐算法工程师" }), {
			title: "推荐算法工程师",
		});
	});
});

describe("自述每一段只取一种来源", () => {
	const external: Partial<RouteSource> = {
		kind: "external",
		unemployed: false,
		description: "负责推荐系统召回，配合算法团队完成上线",
	};

	test("没读过的段，整段原文就是说法", () => {
		assert.deepEqual(of(external), {
			description: "负责推荐系统召回，配合算法团队完成上线",
		});
	});

	test("读过的段，说法是读出来的能力连同投入档，原文不再是说法", () => {
		const phrasings = phrasesOf(
			{
				kind: "external",
				unemployed: false,
				title: "",
				seqL1: "",
				seqL2: "",
				seqL3: "",
				description: external.description as string,
			},
			{
				items: [
					{ text: "推荐系统", engagement: "主导" },
					{ text: "召回", engagement: null },
				],
			},
		);
		assert.deepEqual(phrasings, [
			{ route: "skill", text: "推荐系统", engagement: "主导" },
			{ route: "skill", text: "召回", engagement: null },
		]);
	});

	test("读过但什么都没读出来，也不退回原文：那是模型说这段没有可找的能力", () => {
		assert.deepEqual(of(external, { items: [] }), {});
	});
});

test("待业属性阻止登记和抽取说法进入语料，不依赖岗位文字", () => {
	assert.deepEqual(
		of(
			{
				kind: "external",
				unemployed: true,
				title: "算法",
				description: "算法开发",
			},
			{ items: [{ text: "算法", engagement: "做过" }] },
		),
		{},
	);
});

test("组合方式的身份由样例走一遍得出，每一类说法都在里面", () => {
	// PHRASING 用于计算解析版本哈希，所有说法类型都必须被样例覆盖，否则变更某类格式不会触发重解析。
	const routes = new Set(
		(JSON.parse(PHRASING) as { route: string }[][]).flat().map((p) => p.route),
	);
	assert.deepEqual([...routes].sort(), [
		"description",
		"role",
		"skill",
		"title",
	]);
});
