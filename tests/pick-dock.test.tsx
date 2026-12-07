import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import {
	permissionsFor,
	ViewerPermissions,
} from "#/components/viewer-permissions";
import { abilitiesOf } from "#/lib/auth";
import { PickDock } from "#/routes/s/$turnId/-components/pick-dock";
import type { Pick, Picks } from "#/routes/s/$turnId/-lib/picks";
import { visibleText } from "./render";

const pick = (name: string, rank: number): Pick => ({
	personId: `T000${rank}`,
	empId: `E${rank}`,
	talentType: "在职员工",
	curDept: "",
	curTitle: "",
	curLevel: "",
	recentCompany: "",
	recentTitle: "",
	touchIntent: "",
	lastTouchedAt: null,
	nextFollowUpAt: null,
	accessKey: "0".repeat(32),
	name,
	rank,
	evidence: [],
});

const picks = (chosen: Pick[]): Picks => ({
	clear: () => {},
	picked: new Map(chosen.map((p) => [p.personId, p])),
	pickAll: () => {},
	pointAt: () => false,
	remove: () => {},
	rows: [],
	setShown: () => {},
	shownIds: chosen.map((p) => p.personId),
	shownPicked: chosen.map((p) => p.personId),
	toggle: () => {},
});

const markup = (chosen: Pick[], canExport = true) =>
	renderToStaticMarkup(
		<ViewerPermissions
			value={permissionsFor({
				id: "sample",
				admin: false,
				touchAssist: false,
				abilities: {
					...abilitiesOf({ role: "user", poolAccess: "none" }),
					"export:run": canExport,
				},
			})}
		>
			<PickDock
				loading={false}
				names={["算法"]}
				onAll={() => {}}
				picks={picks(chosen)}
				total={80}
			/>
		</ViewerPermissions>,
	);

describe("选择后浮起来的工具条", () => {
	test("显示人数，并给出两个动作", () => {
		const html = markup([pick("林岚", 1), pick("周予", 2)]);
		assert.match(visibleText(html), /已选\s*2\s*人/);
		assert.ok(html.includes('aria-label="清空已选"'), html);
		assert.ok(html.includes('aria-label="导出 2 人"'), html);
	});

	test("关闭导出能力后仍可选择人员", () => {
		const html = markup([pick("林岚", 1)], false);
		assert.match(html, /aria-label="已选的人"/);
		assert.doesNotMatch(html, /aria-label="导出/);
	});

	test("默认只显示人数，点开才列出选了谁", () => {
		const html = markup([pick("林岚", 1)]);
		assert.doesNotMatch(visibleText(html), /林岚/);
		assert.match(html, /<button[^>]*aria-label="已选的人"/);
	});

	test("一个都没选时不渲染", () => {
		assert.equal(markup([]), "");
	});
});
