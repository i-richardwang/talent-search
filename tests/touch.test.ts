import assert from "node:assert/strict";
import { test } from "node:test";
import {
	changedTouchFields,
	optionalTouchSchema,
	touchChangeSchema,
	touchSchema,
} from "#/kernel/touch";
import {
	copilotReviseTouchOp,
	type OpOf,
	reviseTouchOp,
} from "#/kernel/workspace-ops";

test("修改联系只携带改动，显式留空才清除，助手只能追加备注", () => {
	const before = touchSchema.parse({
		touched: "2026-01-10",
		nextFollowUp: "2026-02-10",
		intent: "流程中",
		notes: "合成纪要",
	});
	const change = changedTouchFields(before, { ...before, nextFollowUp: null });
	assert.deepEqual(change, { nextFollowUp: null });
	const edit: OpOf<"revise_touch"> = {
		kind: "revise_touch",
		touchId: 1,
		touch: change,
	};
	assert.deepEqual(reviseTouchOp.parse(edit), edit);
	assert.deepEqual(copilotReviseTouchOp.parse(edit), edit);
	for (const touch of [
		{},
		{ touched: undefined },
		{ appendNotes: "  " },
		{ notes: "", appendNotes: "追加" },
	])
		assert.equal(touchChangeSchema.safeParse(touch).success, false);
	for (const notes of ["", "合成替换"]) {
		const replace: typeof edit = { ...edit, touch: { ...change, notes } };
		assert.deepEqual(reviseTouchOp.parse(replace), replace);
		assert.equal(copilotReviseTouchOp.safeParse(replace).success, false);
	}
});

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

test("简历可单独入库，一旦填写联系信息就按登记联系的标准校验", () => {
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
