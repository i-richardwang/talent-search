import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { NAV_WIDTH } from "#/components/ui/app-layout";
import {
	ASSISTANT_WIDTH,
	navPrefsOf,
	navToggled,
	shellLayout,
} from "#/routes/-lib/nav-prefs";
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

describe("导航、画布和助手怎么分宽度", () => {
	const prefs = {
		...navPrefsOf("aw=540&w=280"),
		assistantOpen: true,
	};

	test("画布至少留 420px，助手最宽到剩下的宽度", () => {
		assert.deepEqual(shellLayout(1060, true, prefs), {
			assistantMaxWidth: 360,
			canDockAssistant: true,
			navCollapsed: false,
		});
		assert.equal(shellLayout(1440, false, prefs).canDockAssistant, false);
	});

	test("放不下时只是暂时收起导航，记住的偏好不变，变宽就回来", () => {
		const kept = { ...prefs };
		assert.deepEqual(shellLayout(1024, true, prefs), {
			assistantMaxWidth: 560,
			canDockAssistant: true,
			navCollapsed: true,
		});
		assert.deepEqual(prefs, kept);
		assert.equal(shellLayout(1440, true, prefs).navCollapsed, false);
		assert.equal(
			shellLayout(1024, true, { ...prefs, assistantOpen: false }).navCollapsed,
			false,
		);
	});

	test("挤着时手动展开导航，助手让位；放得下就都留着", () => {
		assert.deepEqual(navToggled(true, 1024, true, prefs), {
			assistantOpen: false,
			collapsed: false,
		});
		assert.deepEqual(navToggled(true, 1440, true, prefs), { collapsed: false });
		assert.deepEqual(navToggled(false, 1024, true, prefs), { collapsed: true });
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
