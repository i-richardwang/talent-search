/**
 * 名单一行的第二行：这个人凭哪段经历进的名单。条件名不在这一行重复；凭的是第一行已经写着的
 * 那一段时不重抄；不止一段时写段数，时长写参与排名的累计值。
 */
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ClaimRow } from "#/routes/s/$turnId/-components/claim-evidence";
import type { ClaimLine } from "#/routes/s/$turnId/-lib/claim-lines";
import type { ClaimBasis, Evidence } from "#/search/result";
import { compiledClaim } from "./conditions";
import { visibleText } from "./render";
import { evidence } from "./rows";

const claim = compiledClaim("商家服务");

const basis = (over: Partial<ClaimBasis> = {}): ClaimBasis => ({
	months: 38,
	endDate: null,
	segments: 1,
	...over,
});

const seen = (
	found: ClaimLine["found"],
	shown?: { place: string; title: string },
) =>
	visibleText(
		renderToStaticMarkup(<ClaimRow lines={[{ claim, found }]} shown={shown} />),
	);

const past: Partial<Evidence> = {
	kind: "external",
	company: "某公司",
	department: "",
	endDate: "2020-01-01",
};

describe("名单一行的第二行", () => {
	test("一段外部经历：公司、岗位和那一段的时长，不写条件名", () => {
		const text = seen({
			evidence: evidence(past),
			basis: basis({ endDate: "2020-01-01" }),
		});
		assert.equal(text, "某公司 · 算法工程师 · 外部 3.2 年");
		assert.ok(!text.includes(claim.label));
	});

	test("凭的是现在这份任职：不重抄部门和岗位", () => {
		const one = { evidence: evidence(), basis: basis() };
		assert.equal(seen(one), "现任岗位 · 3.2 年");
		assert.equal(
			seen({ ...one, basis: basis({ segments: 3 }) }),
			"现任岗位 等 3 段 · 累计 3.2 年",
		);
	});

	test("外部候选人凭的是第一行写着的那份工作：不重抄公司和岗位", () => {
		const shown = { place: "某公司", title: "算法工程师" };
		assert.equal(
			seen(
				{ evidence: evidence(past), basis: basis({ endDate: "2020-01-01" }) },
				shown,
			),
			"最近岗位 · 外部 3.2 年",
		);
		assert.equal(
			seen(
				{ evidence: evidence({ ...past, endDate: null }), basis: basis() },
				shown,
			),
			"现任岗位 · 外部 3.2 年",
		);
		assert.equal(
			seen(
				{ evidence: evidence(past), basis: basis({ endDate: "2020-01-01" }) },
				{ place: "另一家公司", title: "算法工程师" },
			),
			"某公司 · 算法工程师 · 外部 3.2 年",
		);
	});

	test("没有命中的主张时空着", () => {
		assert.equal(seen(null), "");
	});
});
