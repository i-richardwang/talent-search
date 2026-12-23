import "./dom";
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, test } from "node:test";
import type { Root } from "react-dom/client";
import type { QueryCondition } from "#/kernel/search/query";

const { act, useState } = await import("react");
const { createRoot } = await import("react-dom/client");
const { KeywordBar } = await import("#/components/keyword-bar");
const { AutoComplete } = await import("#/components/ui/auto-complete");

let host: HTMLElement;
let root: Root;
let searched: string[][] = [];

beforeEach(() => {
	searched = [];
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
});
afterEach(async () => {
	await act(async () => root.unmount());
	document.body.innerHTML = "";
});

const box = () => {
	const input = host.querySelector("input");
	assert.ok(input);
	return input;
};
const tags = () =>
	[...host.querySelectorAll(".ui-tag")].map((tag) => tag.textContent);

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
		input.dispatchEvent(new Event("input", { bubbles: true }));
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

	test("有一个词不行就一个都不加：字留在框里、说清原因、不能提交", async () => {
		await open(2);
		await paste("算法\n定\n外卖");
		assert.deepEqual(tags(), []);
		assert.equal(box().value, "算法、定、外卖");
		assert.match(host.textContent ?? "", /「定」太短.*都没有加上/);
		await type(box(), "算法、定价、外卖");
		assert.match(host.textContent ?? "", /还能再加 2 个，这里有 3 个/);
		const send = host.querySelector<HTMLButtonElement>("[aria-label=搜索]");
		assert.equal(send?.disabled, true);
	});

	test("没回车就提交，写着的几个词各成一条条件", async () => {
		await open();
		await type(box(), "算法、定价");
		await act(async () => host.querySelector("form")?.requestSubmit());
		assert.deepEqual(searched, [["算法", "定价"]]);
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
