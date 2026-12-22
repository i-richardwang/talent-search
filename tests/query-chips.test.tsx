import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { TRUE } from "#/kernel/search/predicate";
import type { QueryCondition } from "#/kernel/search/query";
import { QueryChips } from "#/routes/s/$turnId/-components/query-chips";
import { visibleText } from "./render";

const markup = (conditions: QueryCondition[]) =>
	renderToStaticMarkup(
		<QueryChips conditions={conditions} onChange={() => {}} />,
	);
const seen = (conditions: QueryCondition[]) => visibleText(markup(conditions));

const chip = (
	label: string,
	mode: QueryCondition["mode"] = "must",
	more: Partial<QueryCondition> = {},
): QueryCondition => ({
	id: label,
	label,
	mode,
	from: "experience",
	seek: { patterns: [label] },
	predicate: TRUE,
	...more,
});

describe("查询 chip", () => {
	test("chip 上是那句标签，判断内容和正则不上 chip", () => {
		const text = seen([
			chip("近三年两次绩效 A 及以上", "must", {
				from: "person",
				seek: undefined,
				predicate: {
					kind: "count",
					relation: "rating",
					where: TRUE,
					op: ">=",
					value: 2,
				},
			}),
			chip("在甲辰科技做过推荐", "must", {
				seek: { patterns: ["推荐算法", "推荐系统"] },
			}),
		]);
		assert.match(text, /近三年两次绩效 A 及以上/);
		assert.match(text, /在甲辰科技做过推荐/);
		assert.doesNotMatch(text, /select|rating|推荐系统/);
	});

	test("加分、排除写成字，必须是默认，不写强度", () => {
		const text = seen([
			chip("带团队", "boost"),
			chip("实习", "exclude"),
			chip("算法"),
		]);
		assert.match(text, /带团队\s*加分/);
		assert.match(text, /实习\s*排除/);
		assert.doesNotMatch(text, /必须/);
		assert.doesNotMatch(text, /[+−]/, "强度写成字，不写符号");
	});

	test("停用的仍画在屏幕上，读屏说「已停用」", () => {
		const off = [chip("经理", "must", { off: "user" })];
		assert.match(seen(off), /经理/);
		assert.match(markup(off), /aria-label="[^"]*已停用"/);
	});

	test("读屏读出强度和标签；chip 上不写人数", () => {
		const html = markup([chip("推荐"), chip("实习", "exclude")]);
		assert.match(html, /aria-label="必须，推荐"/);
		assert.match(html, /aria-label="排除，实习"/);
		assert.doesNotMatch(visibleText(html), /\d\s*人/);
	});

	test("多条条件各自可删，只剩一条时只保留条件菜单", () => {
		const other = chip("带团队", "boost", { off: "user" });
		const both = markup([chip("算法"), other]);
		assert.match(both, /aria-label="删除条件「算法」"/);
		assert.match(both, /aria-label="删除条件「带团队」"/);
		for (const last of [chip("算法"), other]) {
			const html = markup([last]);
			assert.match(html, /aria-haspopup="menu"/);
			assert.doesNotMatch(html, /删除条件/);
		}
	});

	test("换不成的旧条件写着「旧条件已停用」，没有菜单可启用，只能删", () => {
		const old = chip("校名很长", "boost", { off: "legacy", seek: undefined });
		const html = markup([old, chip("算法")]);
		assert.match(visibleText(html), /校名很长\s*旧条件已停用/);
		assert.match(html, /aria-label="删除条件「校名很长」"/);
		assert.equal(html.match(/aria-haspopup="menu"/g)?.length, 1);
		assert.doesNotMatch(html, /aria-label="[^"]*校名很长，已停用"/);
	});

	test("没有条件就不画", () => {
		assert.equal(markup([]), "");
	});
});
