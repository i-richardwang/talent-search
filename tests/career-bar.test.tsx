import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { CareerBar, packLanes, ym } from "#/components/career-bar";
import { EVIDENCE_FILL } from "#/components/evidence-dot";
import { classLists } from "./render";
import { experience } from "./rows";

const exp = (id: number, startDate: string, endDate: string | null) =>
	experience({ id, startDate, endDate });

function styleOf(declarations: string): Record<string, string> {
	return Object.fromEntries(
		declarations
			.split(";")
			.filter(Boolean)
			.map((d) => d.split(":").map((s) => s.trim()) as [string, string]),
	);
}

function blocks(html: string) {
	return [...html.matchAll(/<button[^>]*style="([^"]*)"[^>]*>/g)].map((m) =>
		styleOf(m[1] ?? ""),
	);
}

function bandClasses(html: string) {
	return classLists(
		[...html.matchAll(/<button[^>]*>/g)].map((m) => m[0]).join(""),
	);
}

function hireLine(html: string) {
	const tag = [...html.matchAll(/<span aria-hidden="true"[^>]*>/g)]
		.map((m) => m[0])
		.find((t) => classLists(t)[0]?.includes("bg-fg"));
	const style = tag?.match(/style="([^"]*)"/)?.[1];
	return style === undefined ? undefined : styleOf(style);
}

describe("年月折算", () => {
	test("同一年内相差几个月就是几", () => {
		assert.equal(ym("2020-07-01") - ym("2020-03-15"), 4);
	});

	test("跨年按 12 个月算，日不参与", () => {
		assert.equal(ym("2021-03-31") - ym("2020-03-01"), 12);
	});
});

describe("重叠分轨", () => {
	test("不重叠的段全在第一条轨上——大多数人只该看到一条线", () => {
		const lanes = packLanes([
			{ start: 0, end: 10 },
			{ start: 10, end: 20 },
			{ start: 24, end: 30 },
		]);
		assert.deepEqual(lanes, [0, 0, 0]);
	});

	test("同时开始的两段分到两条轨，不会互相盖住", () => {
		const lanes = packLanes([
			{ start: 0, end: 40 },
			{ start: 0, end: 48 },
		]);
		assert.deepEqual(lanes, [0, 1]);
	});

	test("腾出来的轨会被复用，不是每重叠一次就多一条", () => {
		const lanes = packLanes([
			{ start: 0, end: 10 },
			{ start: 5, end: 15 },
			{ start: 20, end: 30 },
		]);
		assert.deepEqual(lanes, [0, 1, 0]);
	});

	test("输入顺序不影响结果：轨号跟着时间走，不跟着数组下标走", () => {
		const spans = [
			{ start: 20, end: 30 },
			{ start: 0, end: 10 },
		];
		assert.deepEqual(packLanes(spans), [0, 0]);
	});
});

describe("带子的几何", () => {
	const rows = [
		exp(1, "2016-01-01", "2020-01-01"),
		exp(2, "2020-01-01", "2024-01-01"),
	];
	test("结束的轨迹标实际终点，有开放经历时才标至今", () => {
		const closed = renderToStaticMarkup(
			<CareerBar hireDate={null} counted={new Set()} rows={rows} />,
		);
		assert.match(closed, /right-0">2024<\/span>/);
		assert.ok(!closed.includes("至今"));
		const open = renderToStaticMarkup(
			<CareerBar
				hireDate={null}
				counted={new Set()}
				rows={[exp(1, "2020-01-01", null)]}
			/>,
		);
		assert.match(open, /right-0">至今<\/span>/);
	});

	test("起点对齐左边，跨度按真实月数计算", () => {
		const html = renderToStaticMarkup(
			<CareerBar hireDate={null} counted={new Set()} rows={rows} />,
		);
		const [a, b] = blocks(html);
		assert.equal(a?.left, "0%");
		assert.equal(a?.width, "calc(50% - 2px)");
		assert.equal(b?.left, "50%");
	});

	test("命中段占满整条轨，未命中段只是中间一道细线", () => {
		const html = renderToStaticMarkup(
			<CareerBar hireDate={null} counted={new Set([1])} rows={rows} />,
		);
		const [matched, missed] = blocks(html);
		assert.equal(matched?.height, "10px");
		assert.equal(missed?.height, "4px");
		assert.equal(missed?.top, "3px");
	});

	test("命中段和证据行的点同色；未命中段不着色", () => {
		const [matched, missed] = bandClasses(
			renderToStaticMarkup(
				<CareerBar counted={new Set([1])} hireDate={null} rows={rows} />,
			),
		);
		assert.ok(matched?.includes(EVIDENCE_FILL));
		assert.ok(!missed?.includes(EVIDENCE_FILL));
	});

	test("入职线按比例定位", () => {
		const html = renderToStaticMarkup(
			<CareerBar hireDate="2020-01-01" counted={new Set()} rows={rows} />,
		);
		assert.equal(hireLine(html)?.left, "50%");
		assert.match(html, /入职 2020/);
	});

	test("入职日落在经历跨度之外时不显示线和标签", () => {
		const html = renderToStaticMarkup(
			<CareerBar hireDate="1999-01-01" counted={new Set()} rows={rows} />,
		);
		assert.equal(hireLine(html), undefined);
		assert.ok(!html.includes("入职"));
	});

	test("单段、同一年之内也不会除以零", () => {
		const html = renderToStaticMarkup(
			<CareerBar
				hireDate={null}
				counted={new Set()}
				rows={[exp(9, "2024-02-01", "2024-05-01")]}
			/>,
		);
		assert.ok(!html.includes("NaN"));
	});

	test("十二月同月起止保留可见宽度，终点年份不移到下一年", () => {
		const html = renderToStaticMarkup(
			<CareerBar
				hireDate={null}
				counted={new Set()}
				rows={[exp(9, "2024-12-01", "2024-12-15")]}
			/>,
		);
		assert.equal(blocks(html)[0]?.width, "calc(100% - 2px)");
		assert.match(html, /right-0">2024<\/span>/);
	});

	test("一段经历都没有时不渲染", () => {
		const html = renderToStaticMarkup(
			<CareerBar hireDate="2020-01-01" counted={new Set()} rows={[]} />,
		);
		assert.equal(html, "");
	});
});
