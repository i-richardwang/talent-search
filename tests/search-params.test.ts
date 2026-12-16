import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { sanitizeFilters, sanitizeLimit } from "#/capabilities/search/params";
import { RESULT_MAX, RESULT_PAGE } from "#/capabilities/search/weights";
import { ALL_MODULES } from "#/kernel/modules";

describe("检索端点参数", () => {
	test("筛选只接受约定形状，并在边界清理文本", () => {
		const filters = sanitizeFilters(
			{
				seq: [{ l1: " 技术 ", l2: " 后端 " }],
				level: [" P6 ", "P7", "P6", "  "],
				minMonths: "24",
				kind: "external",
				company: "  字节  ",
				department: ["推荐平台部", " "],
			},
			ALL_MODULES,
		);
		assert.deepEqual(filters.seq, [{ l1: "技术", l2: "后端" }]);
		assert.deepEqual(filters.level, ["P6", "P7"]);
		assert.equal(filters.minMonths, 24);
		assert.equal(filters.kind, "external");
		assert.deepEqual(filters.company, ["字节"]);
		assert.deepEqual(filters.department, ["推荐平台部"]);
	});

	test("筛选文本在 URL 与 RPC 边界都有硬上限", () => {
		assert.equal(
			sanitizeFilters({ company: "甲".repeat(300) }, ALL_MODULES).company?.[0]
				?.length,
			200,
		);
	});

	test("无效筛选不会变成静默滤空的条件", () => {
		const filters = sanitizeFilters(
			{
				seq: [{ l1: "技术" }, "技术/后端"],
				level: ["  ", ""],
				minMonths: "半个月",
				kind: "contractor",
				school: "  ",
			},
			ALL_MODULES,
		);
		assert.equal(filters.seq, undefined);
		assert.equal(filters.level, undefined);
		assert.equal(filters.minMonths, undefined);
		assert.equal(filters.kind, undefined);
		assert.equal(filters.school, undefined);
	});

	test("页大小有稳定默认值与硬上限", () => {
		for (const value of [
			"",
			"bad",
			"0",
			"-50",
			0,
			-1,
			12.5,
			null,
			undefined,
			{},
		])
			assert.equal(sanitizeLimit(value), RESULT_PAGE);
		assert.equal(sanitizeLimit(RESULT_MAX + 1), RESULT_MAX);
		assert.equal(sanitizeLimit(999_999), RESULT_MAX);
		assert.equal(sanitizeLimit("100"), 100);
	});
});
