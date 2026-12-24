import "./dom";
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, test } from "node:test";
import type { Root } from "react-dom/client";
import type { KeywordField } from "#/kernel/search/keywords";
import type { QueryCondition } from "#/kernel/search/query";
import type { Suggestion } from "#/kernel/search/result";

type Ask = { data: { field: KeywordField; q: string }; signal: AbortSignal };

/** 每次要建议时怎么答；默认没有建议。 */
let answer: (ask: Ask) => Promise<Suggestion[]> = async () => [];

// node:test 的 mock.module 在 Bun 里还没实现；不引入 Bun 的全局类型，只声明用到的一处。
const { mock } = (await import("bun:test" as string)) as {
	mock: { module(id: string, load: () => unknown): void };
};
mock.module("#/surfaces/rpc/search-functions", () => ({
	suggestTerms: (ask: Ask) => answer(ask),
}));

const { act, useState } = await import("react");
const { createRoot } = await import("react-dom/client");
const { KeywordBar } = await import("#/components/keyword-bar");
const { AutoComplete } = await import("#/components/ui/auto-complete");

let host: HTMLElement;
let root: Root;
let searched: string[][] = [];

beforeEach(() => {
	searched = [];
	answer = async () => [];
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
});
afterEach(async () => {
	await act(async () => root.unmount());
	document.body.innerHTML = "";
});

/** 正在用的那个输入框：弹层开着时是弹层里的，否则是主框。 */
const box = () => {
	const input =
		document.querySelector<HTMLInputElement>("[role=dialog] input") ??
		host.querySelector("input");
	assert.ok(input);
	return input;
};
const tags = () =>
	[...document.querySelectorAll(".ui-tag")].map((tag) => tag.textContent);
const offered = () =>
	[...document.querySelectorAll<HTMLElement>("[role=option]")].map(
		(item) => item.textContent,
	);
const said = () => document.body.textContent ?? "";
const industries =
	(...names: string[]) =>
	async (): Promise<Suggestion[]> =>
		names.map((value) => ({ field: "industry", value, people: 3 }));

async function submit() {
	await act(async () => host.querySelector("form")?.requestSubmit());
}

async function toggle(label: string) {
	const button = host.querySelector<HTMLElement>(`[aria-label^="${label}"]`);
	assert.ok(button);
	await act(async () => button.click());
}

const dialog = () => document.querySelector("[role=dialog]");
const send = () => {
	const button = host.querySelector<HTMLButtonElement>("[aria-label=搜索]");
	assert.ok(button);
	return button;
};

/** 点浮层外面的空白处。 */
async function leave() {
	await act(async () => {
		for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup"])
			document.body.dispatchEvent(
				new MouseEvent(type, { bubbles: true, cancelable: true }),
			);
		document.body.click();
	});
}

async function open(room?: number) {
	await act(async () =>
		root.render(
			<KeywordBar
				onSearch={(conditions: QueryCondition[]) => {
					searched.push(conditions.map((c) => c.label));
					return true;
				}}
				room={room}
			/>,
		),
	);
}

async function type(input: HTMLInputElement, text: string) {
	await act(async () => {
		Object.getOwnPropertyDescriptor(
			HTMLInputElement.prototype,
			"value",
		)?.set?.call(input, text);
		// 不带 inputType 的输入会被当成自动填充，不展开建议
		input.dispatchEvent(
			new InputEvent("input", { bubbles: true, inputType: "insertText" }),
		);
	});
}

async function press(key: string, init: KeyboardEventInit = {}) {
	const event = new KeyboardEvent("keydown", {
		bubbles: true,
		cancelable: true,
		key,
		...init,
	});
	await act(async () => box().dispatchEvent(event));
	return event;
}

async function paste(text: string) {
	const clipboardData = new DataTransfer();
	clipboardData.setData("text", text);
	const event = new ClipboardEvent("paste", {
		bubbles: true,
		cancelable: true,
		clipboardData,
	});
	await act(async () => box().dispatchEvent(event));
	return event;
}

describe("关键词输入框", () => {
	test("回车把写下的几个词一起加成标签；输入法还在选字时的回车不算", async () => {
		await open();
		await type(box(), "算法、定价，Product Manager");
		await press("Enter", { isComposing: true });
		assert.deepEqual(tags(), []);
		await press("Enter");
		assert.deepEqual(tags(), ["算法", "定价", "Product Manager"]);
		assert.equal(box().value, "");
	});

	test("粘进来的一列词按行拆开，接着框里已有的字；只有一个词时照常粘贴", async () => {
		await open();
		await type(box(), "推荐");
		box().setSelectionRange(2, 2);
		const list = await paste("算法\n定价\r\n外卖\n");
		assert.ok(list.defaultPrevented);
		assert.deepEqual(tags(), ["推荐算法", "定价", "外卖"]);
		assert.equal((await paste("增长 运营")).defaultPrevented, false);
	});

	test("粘进来的字里有换行就拆，哪怕去掉重复只剩一个词，或换行在最前面", async () => {
		await open();
		await type(box(), "推荐");
		box().setSelectionRange(2, 2);
		assert.ok((await paste("\n定价")).defaultPrevented);
		assert.deepEqual(tags(), ["推荐", "定价"]);
		assert.ok((await paste("算法\n算法")).defaultPrevented);
		assert.deepEqual(tags(), ["推荐", "定价", "算法"]);
		assert.equal((await paste("\n")).defaultPrevented, false);
	});

	test("有一个词不行就一个都不加：字留在框里、说清原因、不能提交", async () => {
		await open(2);
		await paste("算法\n定\n外卖");
		assert.deepEqual(tags(), []);
		assert.equal(box().value, "算法、定、外卖");
		assert.match(host.textContent ?? "", /「定」太短.*都没有加上/);
		await type(box(), "算法、定价、外卖");
		assert.match(host.textContent ?? "", /还能再加 2 个，这里有 3 个/);
		assert.equal(send().disabled, true);
	});

	test("没回车就提交，写着的几个词各成一条条件", async () => {
		await open();
		await type(box(), "算法、定价");
		await submit();
		assert.deepEqual(searched, [["算法", "定价"]]);
	});

	test("字改了、新的建议还没到：上一次的建议不再列出来，不会选错", async () => {
		await open();
		answer = async ({ data }) => [
			{ field: "what", value: `${data.q}工程`, people: null },
		];
		await type(box(), "算法");
		assert.deepEqual(offered(), ["算法直接搜索", "算法工程"]);
		answer = ({ signal }) =>
			new Promise((_, reject) => {
				signal.addEventListener("abort", () => reject(signal.reason));
			});
		await type(box(), "定价");
		assert.deepEqual(offered(), ["定价直接搜索"]);
	});

	test("选中过一条建议又接着改字，回车加的是现在写的，不是刚才选中的", async () => {
		await open();
		answer = async ({ data }) => [
			{ field: "what", value: `${data.q}工程`, people: null },
		];
		await type(box(), "算法");
		await press("ArrowDown");
		await press("ArrowDown");
		await type(box(), "定价");
		await press("Enter");
		assert.deepEqual(tags(), ["定价"]);
		await type(box(), "算法");
		await press("ArrowDown");
		await press("ArrowDown");
		await press("Enter");
		assert.deepEqual(tags(), ["定价", "算法工程"]);
	});
});

describe("行业只从建议里选", () => {
	beforeEach(async () => {
		await open();
		await toggle("行业");
	});

	test("人才库里没有的行业，回车、粘贴、提交都加不进去，照实说没有匹配的", async () => {
		await type(box(), "虚构行业");
		assert.match(said(), /当前范围内没有匹配的行业/);
		await press("Enter");
		assert.match(said(), /当前范围内没有匹配的行业/);
		assert.equal(box().value, "虚构行业");
		await submit();
		await type(box(), "");
		await paste("虚构一\n虚构二");
		assert.match(said(), /行业要从建议里逐个选/);
		await press("Enter");
		await submit();
		assert.deepEqual(tags(), []);
		assert.deepEqual(searched, []);
	});

	test("点建议、或把名字写全再回车，加进去的都是建议里的那个名字", async () => {
		answer = industries("外卖", "Synthetic 外卖");
		await type(box(), "外");
		await press("Enter");
		assert.deepEqual(tags(), [], "没写全就回车不算选");
		const [first] = document.querySelectorAll<HTMLElement>("[role=option]");
		assert.equal(first?.textContent, "外卖3 人");
		await act(async () => first?.click());
		assert.deepEqual(tags(), ["外卖"]);
		await type(box(), "synthetic 外卖");
		await press("Enter");
		assert.deepEqual(tags(), ["外卖", "Synthetic 外卖"]);
		await toggle("行业");
		await submit();
		assert.deepEqual(searched, [["行业 · 外卖 或 Synthetic 外卖"]]);
	});

	test("点外面就收起来：没对上的字清掉，不拦住别的框已经写好的搜索", async () => {
		answer = industries("外卖", "外卖配送");
		await type(box(), "外");
		await leave();
		assert.equal(dialog(), null, "收得起来");
		assert.deepEqual(tags(), []);
		await type(box(), "推荐算法");
		assert.equal(send().disabled, false);
		await toggle("行业");
		assert.equal(box().value, "", "再打开是空的");
		await leave();
		await submit();
		assert.deepEqual(searched, [["推荐算法"]]);
	});

	test("点外面时写的字正好是建议里的一个：收进条件再收起来", async () => {
		answer = industries("Synthetic 外卖", "外卖");
		await type(box(), "synthetic 外卖");
		await leave();
		assert.equal(dialog(), null);
		await submit();
		assert.deepEqual(searched, [["行业 · Synthetic 外卖"]]);
	});

	test("建议没取到时说稍后再试，不说没有，也不说可以直接回车", async () => {
		answer = async () => {
			throw new Error("合成的网络错误");
		};
		await type(box(), "外卖");
		assert.match(said(), /暂时没有建议，请稍后再试/);
		assert.doesNotMatch(said(), /没有匹配|直接回车/);
	});
});

describe("公司这类可以自己写的", () => {
	test("点外面、回车、提交守同一套规矩：能收就收，收不下就留着字说清原因", async () => {
		const long = "名".repeat(200);
		await open();
		await toggle("公司");
		await type(box(), "甲辰、乙巳");
		await leave();
		assert.equal(dialog(), null);
		assert.ok(host.querySelector("[aria-label='公司：甲辰、乙巳']"));

		await toggle("公司");
		await type(box(), long);
		await press("Enter");
		assert.equal(box().value, long);
		assert.match(said(), /太长，最多 99 个字/);
		await leave();
		assert.ok(dialog(), "收不下的字要先改好，不藏起来");
		assert.equal(send().disabled, true);
		await type(box(), "丙午");
		await leave();
		assert.equal(dialog(), null);
		await submit();
		assert.deepEqual(searched, [["甲辰 或 乙巳 或 丙午"]]);
	});
});

test("两类里同名的选项各选各的，不会选错", async () => {
	const picked: string[] = [];
	const options = [
		{ id: "what:外卖", label: "外卖（经历）", value: "外卖" },
		{ id: "industry:外卖", label: "外卖（行业）", value: "外卖" },
	];
	function Demo() {
		const [typed, setTyped] = useState("外卖");
		return (
			<AutoComplete
				onChange={setTyped}
				onSelect={(option) => picked.push(option.id)}
				open
				options={options}
				placeholder=""
				value={typed}
			/>
		);
	}
	await act(async () => root.render(<Demo />));
	const items = [...document.querySelectorAll<HTMLElement>("[role=option]")];
	assert.deepEqual(
		items.map((item) => item.textContent),
		["外卖（经历）", "外卖（行业）"],
	);
	for (const item of items.toReversed()) await act(async () => item.click());
	assert.deepEqual(picked, ["industry:外卖", "what:外卖"]);
	assert.equal(box().value, "外卖");
});
