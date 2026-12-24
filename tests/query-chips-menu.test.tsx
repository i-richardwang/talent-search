import "./dom";
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import type { Root } from "react-dom/client";
import type { QueryCondition } from "#/kernel/search/query";
import { claim, experience, person } from "./conditions";

const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { QueryChips } = await import(
	"#/routes/s/$turnId/-components/query-chips"
);

let host: HTMLElement;
let root: Root;

beforeEach(() => {
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
});
afterEach(async () => {
	await act(async () => root.unmount());
	document.body.innerHTML = "";
});

async function menuOf(
	condition: QueryCondition,
	onChange: (next: QueryCondition[]) => void = () => {},
) {
	await act(async () =>
		root.render(<QueryChips conditions={[condition]} onChange={onChange} />),
	);
	const trigger = host.querySelector<HTMLElement>("[aria-haspopup=menu]");
	assert.ok(trigger);
	await act(async () => trigger.click());
	return [...document.querySelectorAll<HTMLElement>("[role=menuitemradio]")];
}

const names = (items: HTMLElement[]) =>
	items.map((item) => /^(必须|加分|排除)/.exec(item.textContent ?? "")?.[1]);

test("要求累计年限的条件和人员条件一样，没有「排除」可选", async () => {
	assert.deepEqual(names(await menuOf(claim("推荐", { minMonths: 36 }))), [
		"必须",
		"加分",
	]);
});

test("人员条件没有「排除」可选", async () => {
	assert.deepEqual(names(await menuOf(person("level", "P7"))), [
		"必须",
		"加分",
	]);
});

test("换成排除只换强度，条件里不多出没说过的限制", async () => {
	const changed: QueryCondition[][] = [];
	const c = experience({ what: ["外包"], company: ["甲辰"] });
	const items = await menuOf(c, (next) => changed.push(next));
	assert.deepEqual(names(items), ["必须", "加分", "排除"]);
	await act(async () => items[2]?.click());
	assert.deepEqual(changed, [[{ ...c, mode: "exclude" }]]);
});
