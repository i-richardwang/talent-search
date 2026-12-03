import assert from "node:assert/strict";
import { test } from "node:test";
import { optionalTouchSchema, touchSchema } from "#/ingestion/touch";

test("联系记录需要内容、有效意向和有序的跟进日期", () => {
	assert.equal(touchSchema.safeParse({ intent: "开放可聊" }).success, true);
	const base = { touched: null, notes: "" };
	for (const fields of [
		{},
		{ notes: "  " },
		{ intent: "未知" },
		{ touched: "2025-04-05", nextFollowUp: "2025-04-04" },
		{ notes: "字".repeat(2001) },
	])
		assert.equal(touchSchema.safeParse({ ...base, ...fields }).success, false);
	for (const fields of [
		{ intent: "流程中" },
		{ nextFollowUp: "2025-04-05" },
		{ touched: "2025-04-05", nextFollowUp: "2025-04-05" },
	])
		assert.equal(touchSchema.safeParse({ ...base, ...fields }).success, true);
});

test("简历可单独入池，一旦填写联系信息就按登记联系的标准校验", () => {
	assert.equal(optionalTouchSchema.parse({ notes: "   " }), null);
	assert.deepEqual(
		optionalTouchSchema.parse({ notes: "  约下周  " }),
		touchSchema.parse({ notes: "约下周" }),
	);
	for (const input of [
		{ intent: "未知" },
		{ touched: "2026-07-01", nextFollowUp: "2026-06-30" },
		{ notes: "字".repeat(2001) },
	]) {
		assert.equal(optionalTouchSchema.safeParse(input).success, false);
	}
});
