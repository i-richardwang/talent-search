import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { PickDock } from "#/routes/s/$turnId/-components/pick-dock";
import type { Pick, Picks } from "#/routes/s/$turnId/-lib/picks";
import { visibleText } from "./render";

const pick = (name: string, rank: number): Pick => ({
	personId: `T000${rank}`,
	name,
	rank,
});

const picks = (chosen: Pick[]): Picks => ({
	clear: () => {},
	picked: new Map(chosen.map((p) => [p.personId, p])),
	pointAt: () => false,
	remove: () => {},
	rows: [],
	setShown: () => {},
	shownIds: chosen.map((p) => p.personId),
	shownPicked: chosen.map((p) => p.personId),
	toggle: () => {},
});

const markup = (chosen: Pick[], collect = true) =>
	renderToStaticMarkup(<PickDock collect={collect} picks={picks(chosen)} />);

describe("选择后浮起来的工具条", () => {
	test("显示人数，可以加入清单或清空", () => {
		const text = visibleText(markup([pick("林岚", 1), pick("周予", 2)]));
		assert.match(text, /已选\s*2\s*人/);
		assert.match(text, /加入清单/);
		assert.ok(markup([pick("林岚", 1)]).includes('aria-label="清空已选"'));
	});

	test("默认只显示人数，点开才列出选了谁", () => {
		const html = markup([pick("林岚", 1)]);
		assert.doesNotMatch(visibleText(html), /林岚/);
		assert.match(html, /<button[^>]*aria-label="已选的人"/);
	});

	test("不能加入清单时只留人数和已选的人，供AI 助手参考", () => {
		const html = markup([pick("林岚", 1), pick("周予", 2)], false);
		assert.match(visibleText(html), /已选\s*2\s*人/);
		assert.doesNotMatch(visibleText(html), /加入清单/);
		assert.match(html, /<button[^>]*aria-label="已选的人"/);
	});

	test("一个都没选时不渲染", () => {
		assert.equal(markup([]), "");
	});
});
