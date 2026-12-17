import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { FollowUpRow } from "#/capabilities/pool/follow-ups";
import { abilitiesOf } from "#/kernel/auth";
import { ALL_MODULES } from "#/kernel/modules";
import { pageAt, tablePage } from "#/kernel/paging";
import { NavContent } from "#/routes/-components/nav-content";
import {
	type FollowUpActions,
	FollowUpsBoard,
} from "#/routes/follow-ups/-components/follow-ups-board";
import { followUpSearch } from "#/routes/follow-ups/-search";
import { Routed } from "../scripts/design-system/preview/routed";
import { visibleText } from "./render";

const ACTIONS: FollowUpActions = {
	draftTouch: async (_person, text, today) => ({ touched: today, notes: text }),
	recordTouch: async () => {},
	refresh: () => {},
};

const EXTERNAL = {
	talentType: "外部候选人",
	curDept: "",
	curTitle: "",
	curLevel: "",
};

const ROWS: FollowUpRow[] = [
	{
		personId: "F1",
		name: "周合成",
		ownerId: "sample-admin",
		ownerName: "演示管理员",
		ownerProtected: true,
		...EXTERNAL,
		recentCompany: "合成云",
		recentTitle: "平台架构师",
		touchIntent: "积极看机会",
		lastTouchedAt: "2026-11-25",
		nextFollowUpAt: "2026-12-01",
		latestNotes: "约了周三电话",
		lists: [{ id: "list-a", name: "平台负责人", stage: "跟进中" }],
	},
	{
		personId: "F2",
		name: "吴合成",
		ownerId: null,
		ownerName: "",
		ownerProtected: false,
		...EXTERNAL,
		recentCompany: "合成数科",
		recentTitle: "算法工程师",
		touchIntent: "已联系未明确",
		lastTouchedAt: "2026-11-30",
		nextFollowUpAt: "2026-12-02",
		latestNotes: "",
		lists: [],
	},
];

function board(rows: FollowUpRow[], owns = true) {
	return {
		owns,
		table: tablePage(rows, rows.length, pageAt(rows.length, 1)),
	};
}

function render(
	search: Parameters<typeof FollowUpsBoard>[0]["search"],
	rows = ROWS,
	owns?: boolean,
) {
	return renderToStaticMarkup(
		<Routed url="/follow-ups">
			<FollowUpsBoard
				actions={ACTIONS}
				board={board(rows, owns)}
				search={search}
				today="2026-12-02"
			/>
		</Routed>,
	);
}

describe("我的跟进", () => {
	test("两个页签不带人数，一行是意向、下次跟进、最近联系、所在清单、联系备注和登记联系", () => {
		const html = render({});
		const text = visibleText(html);
		assert.match(text, /待跟进 全部/);
		assert.doesNotMatch(text, /待跟进 \d|全部 \d/);
		for (const head of [
			"求职意向",
			"下次跟进",
			"最近联系",
			"寻访清单",
			"联系备注",
		])
			assert.match(html, new RegExp(`<th[^>]*>${head}</th>`));
		assert.doesNotMatch(html, /<th[^>]*>跟进人<\/th>/);
		for (const label of [
			"约了周三电话",
			"逾期 1 天",
			"今天",
			"平台负责人 · 跟进中",
			"登记联系",
		])
			assert.ok(text.includes(label), label);
		assert.match(html, /href="\/follow-ups\/F1"/);
		assert.doesNotMatch(html, /href="\/lists\/list-a"/);
		assert.doesNotMatch(html, /class="ui-filter-button"[^>]*>下次跟进</);
		assert.match(html, /class="ui-filter-button"[^>]*>求职意向</);
		assert.match(html, /class="ui-filter-button"[^>]*>排序</);
	});

	test("「全部」额外提供下次跟进的筛选", () => {
		const html = render({ view: "owned" });
		assert.match(html, /class="ui-filter-button"[^>]*>下次跟进</);
	});

	test("空态按视图说明下一步，有筛选时给清除筛选", () => {
		const dueEmpty = visibleText(render({}, [], true));
		assert.match(dueEmpty, /今天没有要跟进的人/);
		assert.match(dueEmpty, /看全部/);
		assert.doesNotMatch(visibleText(render({}, [], false)), /看全部/);
		const ownedEmpty = render({ view: "owned" }, [], false);
		assert.match(visibleText(ownedEmpty), /你还没有在跟进的候选人/);
		assert.match(ownedEmpty, /href="\/candidates[?"]/);
		const filtered = visibleText(render({ q: "不存在" }, []));
		assert.match(filtered, /没有符合筛选的人/);
		assert.match(filtered, /清除筛选/);
	});

	test("地址只留合法取值，跟进日期只跟着「全部」", () => {
		assert.deepEqual(
			followUpSearch({
				view: "due",
				follow: "due",
				intent: "任意",
				sort: "recent",
				q: "  周  ",
				page: "2",
			}),
			{ sort: "recent", q: "周", page: 2 },
		);
		assert.deepEqual(
			followUpSearch({ view: "owned", follow: "unset", intent: "开放可聊" }),
			{ view: "owned", follow: "unset", intent: "开放可聊" },
		);
	});

	test("导航栏只给能维护外部人才库的账号「我的跟进」，排在新搜索和寻访清单之间", () => {
		const user = {
			id: "u",
			name: "合成账号",
			username: "u",
			admin: false,
			touchAssist: false,
			copilot: false,
			orgs: ["示例科技"],
		};
		const operate = visibleText(
			renderToStaticMarkup(
				<Routed
					root={{
						user: {
							...user,
							abilities: abilitiesOf(
								{ role: "user", poolAccess: "operate" },
								ALL_MODULES,
							),
						},
					}}
				>
					<NavContent />
				</Routed>,
			),
		);
		assert.match(operate, /新搜索 我的跟进 寻访清单 外部人才库/);
		for (const poolAccess of ["read", "none"] as const) {
			const text = visibleText(
				renderToStaticMarkup(
					<Routed
						root={{
							user: {
								...user,
								abilities: abilitiesOf(
									{ role: "user", poolAccess },
									ALL_MODULES,
								),
							},
						}}
					>
						<NavContent />
					</Routed>,
				),
			);
			assert.doesNotMatch(text, /我的跟进/);
		}
		const auditOnly = renderToStaticMarkup(
			<Routed
				root={{
					user: {
						...user,
						abilities: {
							...abilitiesOf({ role: "user", poolAccess: "none" }, ALL_MODULES),
							"audit:read": true,
						},
					},
				}}
			>
				<NavContent />
			</Routed>,
		);
		assert.match(auditOnly, /href="\/audit/);
		assert.doesNotMatch(auditOnly, /href="\/(tasks|accounts)/);
	});
});
