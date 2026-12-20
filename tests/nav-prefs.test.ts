import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { NAV_WIDTH } from "#/components/ui/app-layout";
import { ASSISTANT_WIDTH, navPrefsOf } from "#/routes/-lib/nav-prefs";
import { ago } from "#/routes/-lib/recent";

describe("导航栏记住的样子", () => {
	test("没记过是默认值：展开、默认宽、组都开着", () => {
		assert.deepEqual(navPrefsOf(undefined), {
			assistantWidth: ASSISTANT_WIDTH.default,
			assistantOpen: false,
			collapsed: false,
			folded: [],
			width: NAV_WIDTH.default,
		});
	});

	test("记过的原样读回，宽夹在拖动的范围里", () => {
		assert.deepEqual(navPrefsOf("c=1&g=recent,admin&w=320"), {
			assistantWidth: ASSISTANT_WIDTH.default,
			assistantOpen: false,
			collapsed: true,
			folded: ["recent", "admin"],
			width: 320,
		});
		assert.equal(navPrefsOf("a=1&aw=360").assistantOpen, true);
		assert.equal(navPrefsOf("aw=700").assistantWidth, ASSISTANT_WIDTH.max);
		assert.equal(navPrefsOf("aw=300").assistantWidth, ASSISTANT_WIDTH.min);
		assert.equal(navPrefsOf("w=9999").width, NAV_WIDTH.max);
		assert.equal(navPrefsOf("w=abc").width, NAV_WIDTH.default);
	});
});

describe("多久以前", () => {
	const at = "2026-08-13 10:00";
	test("一小时内按分钟，一天内按小时，一周内按天", () => {
		assert.equal(ago({ ageSeconds: 30, at }), "刚刚");
		assert.equal(ago({ ageSeconds: 5 * 60, at }), "5 分钟前");
		assert.equal(ago({ ageSeconds: 3 * 3600, at }), "3 小时前");
		assert.equal(ago({ ageSeconds: 30 * 3600, at }), "昨天");
		assert.equal(ago({ ageSeconds: 3 * 86400, at }), "3 天前");
	});

	test("再早写日期，一年以前带上年份", () => {
		assert.equal(ago({ ageSeconds: 20 * 86400, at }), "8月13日");
		assert.equal(ago({ ageSeconds: 400 * 86400, at }), "2026年8月");
	});
});
