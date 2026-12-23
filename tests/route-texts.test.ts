import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { Extraction } from "#/capabilities/corpus/extract";
import { phrasesOf, type RouteSource } from "#/capabilities/corpus/route-texts";

const segment = (row: Partial<RouteSource>): RouteSource => ({
	kind: "internal",
	unemployed: false,
	company: "",
	department: "",
	departmentPath: "",
	title: "",
	seqL1: "",
	seqL2: "",
	seqL3: "",
	description: "",
	...row,
});

const of = (row: Partial<RouteSource>, extraction: Extraction | null = null) =>
	Object.fromEntries(
		phrasesOf(segment(row), extraction).map((p) => [p.route, p.text]),
	);

describe("公司内一段任职两条：做什么、在哪个部门", () => {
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

	test("部门写全路径，没有路径才用部门名", () => {
		assert.deepEqual(
			of({
				title: "运营经理",
				department: "外卖运营部",
				departmentPath: "合成集团>本地生活>外卖运营部",
			}),
			{ role: "运营经理", department: "合成集团>本地生活>外卖运营部" },
		);
		assert.equal(of({ department: "外卖运营部" }).department, "外卖运营部");
	});

	test("空的 route 不出现，一行全空就没有 route", () => {
		assert.deepEqual(of({}), {});
	});
});

test("外部的岗位与公司各一条，互不混在一起", () => {
	assert.deepEqual(
		of({ kind: "external", title: "推荐算法工程师", company: "合成外卖科技" }),
		{ title: "推荐算法工程师", company: "合成外卖科技" },
	);
});

describe("登记的文字一直都在，抽取只往上加技能", () => {
	const external: Partial<RouteSource> = {
		kind: "external",
		title: "算法工程师",
		company: "合成科技",
		description: "负责推荐系统召回，配合算法团队完成上线",
	};
	const registered = {
		title: "算法工程师",
		company: "合成科技",
		description: "负责推荐系统召回，配合算法团队完成上线",
	};

	test("没读过的段、什么都没抽出来的段，一样按登记的文字找", () => {
		assert.deepEqual(of(external), registered);
		assert.deepEqual(of(external, { items: [] }), registered);
	});

	test("读过的段多出技能，连同投入档；原文还在", () => {
		const phrasings = phrasesOf(segment(external), {
			items: [
				{ text: "推荐系统", engagement: "主导" },
				{ text: "召回", engagement: null },
			],
		});
		assert.deepEqual(phrasings, [
			...phrasesOf(segment(external), null),
			{ route: "skill", text: "推荐系统", engagement: "主导" },
			{ route: "skill", text: "召回", engagement: null },
		]);
	});
});

test("待业的段没有任何说法，不看岗位文字", () => {
	assert.deepEqual(
		of(
			{
				kind: "external",
				unemployed: true,
				title: "算法",
				company: "合成科技",
				description: "算法开发",
			},
			{ items: [{ text: "算法", engagement: "做过" }] },
		),
		{},
	);
});
