import assert from "node:assert/strict";
import { test } from "node:test";
import { touchSchema } from "#/ingestion/touch";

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
		{ intent: "推进中" },
		{ nextFollowUp: "2025-04-05" },
		{ touched: "2025-04-05", nextFollowUp: "2025-04-05" },
	])
		assert.equal(touchSchema.safeParse({ ...base, ...fields }).success, true);
});
