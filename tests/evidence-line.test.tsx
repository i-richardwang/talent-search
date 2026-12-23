import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { ClaimBasis, Evidence } from "#/kernel/search/result";
import {
	EvidenceLine,
	MissedClaims,
} from "#/routes/s/$turnId/-components/evidence";
import { classesWith, visibleText } from "./render";
import { evidence as row } from "./rows";

const evidence = (over: Partial<Evidence> = {}) =>
	row({ department: "某部门", ...over });

const basis = (over: Partial<ClaimBasis> = {}): ClaimBasis => ({
	months: 27,
	endDate: null,
	segments: 1,
	...over,
});

const markup = (h: Evidence, b: ClaimBasis) =>
	renderToStaticMarkup(
		<EvidenceLine basis={b} boost={false} evidence={h} name="算法" />,
	);

const seen = (h: Evidence, b: ClaimBasis) => visibleText(markup(h, b));

describe("一行证据看得见的部分", () => {
	test("有命中就必须看得见时长，不能只剩一颗点", () => {
		assert.match(seen(evidence(), basis()), /2\.3 年/);
	});

	test("显示的是参与打分的累计月数", () => {
		assert.match(seen(evidence(), basis({ months: 60 })), /5\.0 年/);
	});

	test("一段时按经历来源写，多段时写累计", () => {
		assert.match(seen(evidence(), basis()), /公司内 2\.3 年/);
		assert.match(seen(evidence({ kind: "external" }), basis()), /外部 2\.3 年/);
		for (const kind of ["external", "internal"] as const)
			assert.match(
				seen(evidence({ kind }), basis({ segments: 2 })),
				/累计 2\.3 年/,
			);
	});

	test("还在做的把数字提到次要色，做完了的留在三级灰", () => {
		const number = (b: ClaimBasis) =>
			classesWith(markup(evidence(), b), "tabular-nums") ?? [];
		const ongoing = number(basis({ endDate: null }));
		assert.ok(ongoing.includes("text-fg-secondary"), ongoing.join(" "));
		assert.ok(!ongoing.includes("text-fg-tertiary"), ongoing.join(" "));
		const ended = number(basis({ endDate: "2021-06-01" }));
		assert.ok(ended.includes("text-fg-tertiary"), ended.join(" "));
		assert.ok(!ended.includes("text-fg-secondary"), ended.join(" "));
	});

	test("主张的名字总会显示：上下几行靠它对照", () => {
		assert.match(seen(evidence(), basis()), /算法/);
	});

	test("写出来的必须是真正命中的那个字段，不是固定取岗位", () => {
		const byRole = seen(
			evidence({ route: "role", department: "算法平台部" }),
			basis(),
		);
		assert.match(byRole, /任职记录/);
		assert.match(byRole, /算法工程师/);
		assert.match(byRole, /算法平台部/);

		const byTitle = seen(evidence({ route: "title" }), basis());
		assert.match(byTitle, /岗位/);
		assert.match(byTitle, /算法工程师/);
	});

	test("简历原文命中时不显示引用的原文", () => {
		const said = seen(evidence({ route: "description" }), basis());
		assert.match(said, /简历原文/);
		assert.match(said, /算法工程师/);
		assert.match(said, /某部门/);
	});

	test("抽取的能力写出类型，投入档跟在说法前面", () => {
		const bySkill = seen(
			evidence({ route: "skill", phrase: "Spark" }),
			basis(),
		);
		assert.match(bySkill, /技能/);
		assert.match(bySkill, /Spark/);
		assert.doesNotMatch(bySkill, /能力词/);

		const byDepth = seen(
			evidence({
				route: "skill",
				phrase: "推荐系统",
				engagement: "主导",
			}),
			basis(),
		);
		assert.match(byDepth, /技能/);
		assert.match(byDepth, /主导 · 推荐系统/);
	});

	test("部门命中写出全路径，公司命中写出公司名，都带上当时的岗位", () => {
		const byDepartment = seen(
			evidence({
				route: "department",
				department: "外卖运营部",
				departmentPath: "合成集团>本地生活>外卖运营部",
			}),
			basis(),
		);
		assert.match(byDepartment, /任职部门/);
		assert.match(byDepartment, /合成集团 \/ 本地生活 \/ 外卖运营部/);
		assert.match(byDepartment, /算法工程师/);
		assert.match(
			seen(
				evidence({ route: "department", department: "外卖运营部" }),
				basis(),
			),
			/外卖运营部/,
		);

		const byCompany = seen(
			evidence({ route: "company", kind: "external", company: "合成外卖科技" }),
			basis(),
		);
		assert.match(byCompany, /公司 合成外卖科技/);
		assert.match(byCompany, /算法工程师/);
	});
});

describe("没命中的条件合成一行", () => {
	const missed = (names: string[]) =>
		visibleText(renderToStaticMarkup(<MissedClaims names={names} />));

	test("没命中要说出来，不是留一片空白让人以为还没加载完", () => {
		assert.match(missed(["算法", "风控"]), /未命中/);
		assert.match(missed(["算法", "风控"]), /算法、风控/);
	});

	test("全部命中时它不占位——一行说不出东西的灰字比不写更糟", () => {
		assert.equal(missed([]), "");
	});
});
