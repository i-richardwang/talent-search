import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
	type RouteSource,
	registeredPhrases,
	skillPhrases,
} from "#/capabilities/corpus/route-texts";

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
	...row,
});

const of = (row: Partial<RouteSource>) =>
	Object.fromEntries(
		registeredPhrases(segment(row)).map((p) => [p.route, p.text]),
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

	test("部门写全路径；路径里没有登记的部门名时接在末段，两处都搜得到", () => {
		assert.deepEqual(
			of({
				title: "运营经理",
				department: "外卖运营部",
				departmentPath: "合成集团>本地生活>外卖运营部",
			}),
			{ role: "运营经理", department: "合成集团>本地生活>外卖运营部" },
		);
		assert.equal(of({ department: "外卖运营部" }).department, "外卖运营部");
		assert.equal(
			of({ departmentPath: "合成集团>业务中心" }).department,
			"合成集团>业务中心",
		);
		assert.equal(
			of({ departmentPath: "合成集团>业务中心", department: "外卖组" })
				.department,
			"合成集团>业务中心>外卖组",
		);
		assert.equal(
			of({ departmentPath: "合成集团>外卖组>一组", department: "外卖组" })
				.department,
			"合成集团>外卖组>一组",
			"路径中间已经有这个名字，不重复写",
		);
		assert.equal(
			of({ departmentPath: "合成集团>外卖组二部", department: "外卖组" })
				.department,
			"合成集团>外卖组二部>外卖组",
			"按整级比，不按包含比",
		);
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

test("读过的段多出技能，连同投入档", () => {
	assert.deepEqual(
		skillPhrases({
			items: [
				{ text: "推荐系统", engagement: "主导" },
				{ text: "召回", engagement: null },
			],
		}),
		[
			{ route: "skill", text: "推荐系统", engagement: "主导" },
			{ route: "skill", text: "召回", engagement: null },
		],
	);
	assert.deepEqual(skillPhrases({ items: [] }), []);
});

test("待业的段没有任何说法，不看岗位文字", () => {
	assert.deepEqual(
		of({
			kind: "external",
			unemployed: true,
			title: "算法",
			company: "合成科技",
		}),
		{},
	);
});
