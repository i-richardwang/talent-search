import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { Checkbox, CheckboxGroup } from "#/components/ui/checkbox";

const ALL = ["a", "b", "c"];

const render = (value: string[]) =>
	renderToStaticMarkup(
		<CheckboxGroup allValues={ALL} value={value}>
			<Checkbox aria-label="全选" parent />
			{ALL.map((item) => (
				<Checkbox aria-label={item} key={item} value={item} />
			))}
		</CheckboxGroup>,
	);

const parentBox = (html: string) => {
	const start = html.indexOf('aria-label="全选"');
	const end = html.indexOf(`aria-label="${ALL[0]}"`);
	assert.ok(start >= 0 && end > start, "找不到全选框");
	return html.slice(start, end);
};

const parentIcons = (html: string) =>
	[...parentBox(html).matchAll(/lucide-(minus|check)\b/g)].map(
		([, name]) => name,
	);

describe("全选框", () => {
	test("选了一部分画减号", () => {
		assert.deepEqual(parentIcons(render(["a"])), ["minus"]);
	});

	test("全选画对勾", () => {
		assert.deepEqual(parentIcons(render(ALL)), ["check"]);
	});

	test("都没选时不画图标", () => {
		assert.deepEqual(parentIcons(render([])), []);
	});
});
