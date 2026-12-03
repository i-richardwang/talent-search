/**
 * 就地编辑的三种结局：存上了收起、没存上留字、Esc 放弃。没存上时调用处 reject，组件不往外
 * 抛，字和焦点留在输入框里，可以再按回车；不能存空的只剩空白时保存不可用，回车不提交。
 */
import "./dom";
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, test } from "node:test";
import type { Root } from "react-dom/client";

const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { EditableText } = await import("#/components/ui/editable-text");

let host: HTMLElement;
let root: Root;
const unhandled: unknown[] = [];
const collect = (reason: unknown) => unhandled.push(reason);

beforeEach(() => {
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
	unhandled.length = 0;
	process.on("unhandledRejection", collect);
});

afterEach(() => {
	act(() => root.unmount());
	host.remove();
	process.off("unhandledRejection", collect);
});

/** 一次保存：调用处拿到的字和由测试决定的结局。 */
function pending() {
	const calls: string[] = [];
	let settle: { resolve: () => void; reject: (error: Error) => void } | null =
		null;
	const onChangeEnd = (next: string) => {
		calls.push(next);
		return new Promise<void>((resolve, reject) => {
			settle = { reject, resolve };
		});
	};
	return {
		calls,
		onChangeEnd,
		async reject() {
			await act(async () => settle?.reject(new Error("没存上")));
		},
		async resolve() {
			await act(async () => settle?.resolve());
		},
	};
}

function render(
	onChangeEnd: (next: string) => Promise<void> | void,
	props: { required?: boolean } = {},
) {
	act(() =>
		root.render(
			<EditableText
				aria-label="清单名称"
				onChangeEnd={onChangeEnd}
				value="后端负责人"
				{...props}
			/>,
		),
	);
}

const field = () => host.querySelector<HTMLInputElement>("input");
const button = (name: string) =>
	host.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`);

function edit(text: string) {
	act(() => button("编辑清单名称")?.click());
	const input = field();
	assert.ok(input, "点铅笔之后换成输入框");
	const setValue = Object.getOwnPropertyDescriptor(
		HTMLInputElement.prototype,
		"value",
	)?.set;
	act(() => {
		setValue?.call(input, text);
		input.dispatchEvent(new Event("input", { bubbles: true }));
	});
	return input;
}

function press(input: HTMLInputElement, key: string) {
	act(() => {
		input.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key }));
	});
}

describe("就地编辑", () => {
	test("存上了：收起，显示新的字，焦点回到铅笔", async () => {
		const save = pending();
		render(save.onChangeEnd);
		press(edit("推荐算法负责人"), "Enter");
		assert.deepEqual(save.calls, ["推荐算法负责人"]);
		await save.resolve();
		assert.equal(field(), null);
		assert.equal(document.activeElement, button("编辑清单名称"));
	});

	test("没存上：字和焦点留在输入框里，不往外抛，可以再按回车", async () => {
		const save = pending();
		render(save.onChangeEnd);
		const input = edit("推荐算法负责人");
		press(input, "Enter");
		await save.reject();
		assert.equal(field(), input);
		assert.equal(input.value, "推荐算法负责人");
		assert.equal(document.activeElement, input);
		assert.deepEqual(unhandled, []);
		press(input, "Enter");
		assert.deepEqual(save.calls, ["推荐算法负责人", "推荐算法负责人"]);
	});

	test("点保存没存上：焦点从按钮回到输入框", async () => {
		const save = pending();
		render(save.onChangeEnd);
		const input = edit("推荐算法负责人");
		act(() => button("保存")?.click());
		await save.reject();
		assert.equal(input.value, "推荐算法负责人");
		assert.equal(document.activeElement, input);
		assert.deepEqual(unhandled, []);
	});

	test("Esc 放弃：不保存，收起后还是原来的字", () => {
		const calls: string[] = [];
		render((next) => {
			calls.push(next);
		});
		press(edit("推荐算法负责人"), "Escape");
		assert.equal(field(), null);
		assert.deepEqual(calls, []);
		assert.match(host.textContent ?? "", /后端负责人/);
	});

	test("不能存空：只剩空白时保存不可用，回车不提交", () => {
		const calls: string[] = [];
		render(
			(next) => {
				calls.push(next);
			},
			{ required: true },
		);
		const input = edit("  ");
		assert.equal(button("保存")?.disabled, true);
		press(input, "Enter");
		assert.deepEqual(calls, []);
		assert.equal(field(), input);
	});
});
