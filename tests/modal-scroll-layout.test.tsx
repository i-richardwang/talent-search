import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { OrgPicker } from "#/components/org-picker";

const LARGE_TREE = [
	{ path: "CEO", name: "CEO", depth: 0 },
	...Array.from({ length: 24 }, (_, i) => ({
		path: `CEO>部门${i + 1}`,
		name: `部门${i + 1}`,
		depth: 1,
	})),
];

describe("组织选择", () => {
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
