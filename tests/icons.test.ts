import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { drawText } from "../scripts/icons/draw";

test("public/ 下的图标与标志图形、配色令牌一致：改了来源要运行 bun run icons", () => {
	for (const [name, expected] of Object.entries(drawText())) {
		assert.equal(
			readFileSync(new URL(`../public/${name}`, import.meta.url), "utf8"),
			expected,
			`public/${name} 过期`,
		);
	}
});
