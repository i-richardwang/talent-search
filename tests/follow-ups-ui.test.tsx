import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { pageAt, tablePage } from "#/lib/paging";
import { NavContent } from "#/routes/-components/nav-content";
import {
	type FollowUpActions,
	FollowUpsBoard,
} from "#/routes/follow-ups/-follow-ups-board";
import { followUpSearch } from "#/routes/follow-ups/-search";
import type { FollowUpRow } from "#/server/follow-ups";
import { Routed } from "../scripts/design-system/preview/routed";
import { visibleText } from "./render";

const ACTIONS: FollowUpActions = {
	draftTouch: async (_person, text, today) => ({ touched: today, notes: text }),
	recordTouch: async () => {},
	refresh: () => {},
};

const ROWS: FollowUpRow[] = [
	{
		personId: "F1",
		name: "周合成",
		company: "合成云",
		title: "平台架构师",
		touchIntent: "积极看机会",
		lastTouchedAt: "2026-11-25",
		nextFollowUpAt: "2026-12-01",
		latestNotes: "约了周三电话",
		lists: [{ id: "list-a", name: "平台负责人", stage: "跟进中" }],
	},
	{
		personId: "F2",
		name: "吴合成",
		company: "合成数科",
		title: "算法工程师",
		touchIntent: "已联系未明确",
		lastTouchedAt: "2026-11-30",
		nextFollowUpAt: "2026-12-02",
		latestNotes: "",
		lists: [],
	},
];

function board(rows: FollowUpRow[], counts = { due: 2, owned: 5 }) {
	return {
		counts,
		table: tablePage(rows, rows.length, pageAt(rows.length, 1)),
	};
}

function render(
	search: Parameters<typeof FollowUpsBoard>[0]["search"],
	rows = ROWS,
	counts?: { due: number; owned: number },
) {
	return renderToStaticMarkup(
		<Routed url="/follow-ups">
			<FollowUpsBoard
				actions={ACTIONS}
				board={board(rows, counts)}
				search={search}
				today="2026-12-02"
			/>
		</Routed>,
	);
}

describe("我的跟进", () => {
	test("两个视图的标签带人数，行内有求职意向、跟进进度、进行中清单与登记联系", () => {
		const html = render({});
		const text = visibleText(html);
		assert.match(text, /待我跟进 2/);
		assert.match(text, /我负责的 5/);
		for (const label of [
			"求职意向",
			"跟进进度",
			"进行中的寻访清单",
			"最新备注",
			"约了周三电话",
			"2026-12-01 · 逾期",
			"2026-12-02 · 今日",
			"平台负责人",
			"· 跟进中",
			"登记联系",
		])
			assert.ok(text.includes(label), label);
		assert.match(html, /href="\/lists\/list-a"/);
		assert.match(html, /href="\/follow-ups\/F1"/);
		// 没有进行中清单的人写一道横线
		assert.match(text, /吴合成 合成数科 · 算法工程师 已联系未明确 .*— /);
		// 「待我跟进」本身就是到期这一档，不再给跟进日期筛选
		assert.doesNotMatch(html, /aria-label="跟进日期"/);
		assert.match(html, /aria-label="求职意向"/);
		assert.match(html, /aria-label="排序"/);
	});

	test("「我负责的」额外提供跟进日期筛选", () => {
		const html = render({ view: "owned" });
		assert.match(html, /aria-label="跟进日期"/);
	});

	test("空态按视图说明下一步，有筛选时给清除筛选", () => {
		const dueEmpty = visibleText(render({}, [], { due: 0, owned: 3 }));
		assert.match(dueEmpty, /今天没有到期的跟进/);
		assert.match(dueEmpty, /查看我负责的/);
		const ownedEmpty = render({ view: "owned" }, [], { due: 0, owned: 0 });
		assert.match(visibleText(ownedEmpty), /你还没有负责的候选人/);
		assert.match(ownedEmpty, /href="\/pools[?"]/);
		const filtered = visibleText(render({ q: "不存在" }, [], undefined));
		assert.match(filtered, /没有匹配的候选人/);
		assert.match(filtered, /清除筛选/);
	});

	test("地址只留合法取值，跟进日期只跟着「我负责的」", () => {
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

	test("导航栏只给可维护外部人才池的账号「我的跟进」，排在新搜索和寻访清单之间", () => {
		const user = {
			id: "u",
			name: "合成账号",
			username: "u",
			admin: false,
			touchAssist: false,
			orgs: ["示例科技"],
		};
		const operate = visibleText(
			renderToStaticMarkup(
				<Routed root={{ user: { ...user, poolAccess: "operate" } }}>
					<NavContent />
				</Routed>,
			),
		);
		assert.match(operate, /新搜索 我的跟进 寻访清单 外部人才池/);
		for (const poolAccess of ["read", "none"] as const) {
			const text = visibleText(
				renderToStaticMarkup(
					<Routed root={{ user: { ...user, poolAccess } }}>
						<NavContent />
					</Routed>,
				),
			);
			assert.doesNotMatch(text, /我的跟进/);
		}
	});
});
