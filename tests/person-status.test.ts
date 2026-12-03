/** 人的状态的写法：名单、详情和导出读同一份，日期和跟进人错一个字各处一起错。 */
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
	dayLabel,
	followUpLabel,
	followUpState,
	intentOf,
	ownerLabel,
} from "#/lib/person-status";

const today = "2026-12-03";

describe("日期", () => {
	test("近的三天说今天、明天、昨天", () => {
		assert.equal(dayLabel("2026-12-03", today), "今天");
		assert.equal(dayLabel("2026-12-04", today), "明天");
		assert.equal(dayLabel("2026-12-02", today), "昨天");
	});

	test("今年的只写月日，别的年份带上年", () => {
		assert.equal(dayLabel("2026-12-08", today), "12月8日");
		assert.equal(dayLabel("2027-01-05", today), "2027年1月5日");
	});

	test("跨月跨年按日历算天数", () => {
		assert.equal(followUpLabel("2026-11-30", today), "逾期 3 天");
		assert.equal(followUpLabel("2027-01-01", "2026-12-31"), "明天");
	});
});

describe("下次跟进", () => {
	test("只有过期和今天要动手", () => {
		assert.equal(followUpState("2026-12-02", today), "overdue");
		assert.equal(followUpState("2026-12-03", today), "today");
		assert.equal(followUpState("2026-12-04", today), "later");
		assert.equal(followUpLabel("2026-12-03", today), "今天");
	});
});

describe("跟进人", () => {
	test("自己写我，没有人写未分配，别人写名字", () => {
		assert.equal(ownerLabel({ id: "a", name: "王一" }, "a"), "我");
		assert.equal(ownerLabel({ id: "b", name: "李二" }, "a"), "李二");
		assert.equal(ownerLabel({ id: null, name: "" }, "a"), "未分配");
	});
});

describe("求职意向", () => {
	test("员工没有意向", () => {
		assert.equal(
			intentOf({ talentType: "在职员工", touchIntent: "开放可聊" }),
			null,
		);
		assert.equal(
			intentOf({ talentType: "外部候选人", touchIntent: "开放可聊" }),
			"开放可聊",
		);
		assert.equal(intentOf({ talentType: "外部候选人", touchIntent: "" }), null);
	});
});
