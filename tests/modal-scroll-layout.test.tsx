import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { OrgPicker } from "#/components/org-picker";
import { experienceDates, periods, type Resume } from "#/ingestion/resume";

const ROOT = resolve(import.meta.dirname, "..");

const LARGE_TREE = [
	{ path: "CEO", name: "CEO", depth: 0, people: 20000 },
	...Array.from({ length: 24 }, (_, i) => ({
		path: `CEO>部门${i + 1}`,
		name: `部门${i + 1}`,
		depth: 1,
		people: 100 + i,
	})),
];

describe("ScrollArea 封顶高度契约", () => {
	test("scroll-area.css 向视口传递 max-height 并裁剪外层溢出", () => {
		const css = readFileSync(
			resolve(ROOT, "src/components/ui/scroll-area.css"),
			"utf8",
		);
		const rootRule = /\.ui-scroll-area\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
		const viewportRule =
			/\.ui-scroll-area-viewport\s*\{([\s\S]*?)\n\}/.exec(css)?.[1] ?? "";

		assert.match(rootRule, /overflow:\s*hidden;/);
		assert.match(rootRule, /display:\s*flex;/);
		assert.match(rootRule, /flex-direction:\s*column;/);
		assert.match(viewportRule, /max-height:\s*inherit;/);
		assert.match(viewportRule, /min-height:\s*0;/);
	});

	test("OrgPicker 裁剪圆角并隔离滚轮链", () => {
		const html = renderToStaticMarkup(
			<OrgPicker onChange={() => {}} single tree={LARGE_TREE} value={[]} />,
		);
		assert.match(html, /ui-block-outlined overflow-hidden/);
		assert.match(html, /ui-scroll-area max-h-64/);
		assert.match(
			html,
			/ui-scroll-area-viewport[^>]*data-has-overflow-y:overscroll-y-contain/,
		);
	});
});

describe("深色浮层与组织选择", () => {
	test("modal.css 与 input.css 覆盖暗色浮层表面令牌和暗色聚焦态", () => {
		const modalCss = readFileSync(
			resolve(ROOT, "src/components/ui/modal.css"),
			"utf8",
		);
		const inputCss = readFileSync(
			resolve(ROOT, "src/components/ui/input.css"),
			"utf8",
		);
		const modalSurface =
			/:where\(\.dark\)\s*\.ui-modal-popup-inner\s*\{([^{}]*)\}/.exec(
				modalCss,
			)?.[1] ?? "";
		const darkInput =
			/:where\(\.dark\)\s*\.ui-input-auto\s*\{((?:[^{}]|\{[^{}]*\})*)\}/.exec(
				inputCss,
			)?.[1] ?? "";
		assert.match(modalSurface, /--color-container:\s*var\(--color-elevated\)/);
		assert.match(
			modalSurface,
			/--color-border-secondary:\s*var\(--color-fill-secondary\)/,
		);
		const darkFocus =
			/&:focus-within\s*\{([^{}]*)\}/.exec(darkInput)?.[1] ?? "";
		assert.match(darkFocus, /border-color:\s*var\(--color-primary-border\)/);
		assert.match(
			darkFocus,
			/box-shadow:\s*0 0 0 2px var\(--color-fill-tertiary\)/,
		);
	});

	test("OrgPicker 支持禁用透传、可读路径展示与加载失败重试（不卡死骨架）", () => {
		const disabledHtml = renderToStaticMarkup(
			<OrgPicker
				disabled
				onChange={() => {}}
				single
				tree={LARGE_TREE}
				value={["CEO>部门1"]}
			/>,
		);
		assert.match(disabledHtml, /data-disabled=""/);
		assert.match(disabledHtml, /<p[^>]*>CEO \/ 部门1<\/p>/);
		assert.doesNotMatch(disabledHtml, /<p[^>]*>CEO&gt;部门1<\/p>/);

		const failedHtml = renderToStaticMarkup(
			<OrgPicker
				error="组织目录未能加载"
				onChange={() => {}}
				onRetry={() => {}}
				single
				tree={null}
				value={[]}
			/>,
		);
		assert.match(failedHtml, /组织目录未能加载/);
		assert.match(failedHtml, /重新加载/);
		assert.doesNotMatch(failedHtml, /ui-skeleton/);
	});
});

test("简历核对与发布用同一个采集日和起止日期规则", () => {
	const capturedOn = "2024-03-12";
	const resume: Resume = {
		name: "合成候选人",
		school: "",
		education: "",
		contacts: { phone: "", email: "", wechat: "" },
		experiences: [],
	};
	for (const [start, end, field, expected] of [
		["", "至今", "start", "请填写开始日期"],
		["2024-01", "", "end", "请填写结束日期，仍在职请填「至今」"],
		["2024-01", "2024-04", "end", "经历日期不能在未来"],
		["2024-02", "2024-01", "end", "结束日期早于开始日期"],
	] as const) {
		const job = { start, end, company: "", title: "合成岗位", description: "" };
		const edited = { ...resume, experiences: [job] };
		assert.equal(experienceDates(job, capturedOn)[field].error, expected);
		assert.throws(() => periods(edited, capturedOn), {
			message: `第 1 段：${expected}`,
		});
	}
	const incomplete = {
		start: "",
		end: "至今",
		company: "",
		title: "合成岗位",
		description: "",
	};
	assert.deepEqual(
		periods({ ...resume, experiences: [incomplete] }, capturedOn, "draft"),
		[],
	);
	const valid = { ...incomplete, start: "2024-01", end: "2024-03" };
	assert.equal(
		periods({ ...resume, experiences: [valid] }, capturedOn)[0]?.endDate,
		capturedOn,
	);
});
