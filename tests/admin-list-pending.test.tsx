import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, test } from "node:test";
import {
	createMemoryHistory,
	createRootRoute,
	createRoute,
	createRouter,
	RouterProvider,
} from "@tanstack/react-router";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
	permissionsFor,
	ViewerPermissions,
} from "#/components/viewer-permissions";
import { abilitiesOf, isAdmin, type PoolAccess } from "#/lib/auth";
import { pageAt, tablePage } from "#/lib/paging";
import {
	isListPending,
	listSearchParams,
} from "#/routes/-components/admin-page";
import { poolSearch, readOnlyPoolRedirect } from "#/routes/-lib/pool-search";
import {
	type PoolActions,
	PoolBoard,
} from "#/routes/pools/-components/pool-board";
import { defaultUploadPool } from "#/routes/pools/-lib/pool-view";
import { TermTable } from "#/routes/terms/-components/term-table";
import { visibleText } from "./render";

const ROOT = resolve(import.meta.dirname, "..");

const NOOP_POOL_ACTIONS: PoolActions = {
	loadAssignees: async () => [],
	assignOwners: async (people) => ({ updated: people.length, skipped: 0 }),
	decide: async () => {},
	upload: async () => {},
	draftTouch: async (_person, text, today) => ({ touched: today, notes: text }),
	recordTouch: async () => {},
	savePool: async () => {},
	orgs: async () => [],
	refresh: () => {},
};

const POOLS = [
	{ id: "external", name: "外部人才池", org_path: null },
	{ id: "second", name: "合成目标人才池", org_path: null },
];

async function renderAt(
	path: string,
	element: () => ReactNode,
	account: { role: string; poolAccess: PoolAccess } = {
		role: "admin",
		poolAccess: "operate",
	},
) {
	const user = {
		id: "test-viewer",
		admin: isAdmin(account.role),
		touchAssist: false,
		abilities: abilitiesOf(account),
	};
	const root = createRootRoute({
		loader: () => ({ user }),
	});
	const page = createRoute({
		getParentRoute: () => root,
		path,
		component: element,
	});
	const router = createRouter({
		routeTree: root.addChildren([page]),
		history: createMemoryHistory({ initialEntries: [path] }),
	});
	await router.load();
	return renderToStaticMarkup(
		<ViewerPermissions value={permissionsFor(user)}>
			<RouterProvider router={router} />
		</ViewerPermissions>,
	);
}

describe("isListPending", () => {
	test("同一列表页换查询参数且处于 pending 时返回 true", () => {
		assert.equal(
			isListPending("/pools", {
				status: "pending",
				location: { pathname: "/pools", searchStr: "?tab=imports" },
				resolvedLocation: { pathname: "/pools", searchStr: "" },
			}),
			true,
		);
	});

	test("已完成、原地刷新（轮询 invalidate）、打开详情或切去别页都返回 false", () => {
		assert.equal(
			isListPending("/pools", {
				status: "idle",
				location: { pathname: "/pools", searchStr: "?tab=imports" },
				resolvedLocation: { pathname: "/pools", searchStr: "" },
			}),
			false,
		);
		assert.equal(
			isListPending("/pools", {
				status: "pending",
				location: { pathname: "/pools", searchStr: "?tab=imports" },
				resolvedLocation: { pathname: "/pools", searchStr: "?tab=imports" },
			}),
			false,
		);
		assert.equal(
			isListPending("/data", {
				status: "pending",
				location: { pathname: "/data/P01", searchStr: "?q=a" },
				resolvedLocation: { pathname: "/data", searchStr: "?q=a" },
			}),
			false,
		);
		assert.equal(
			isListPending("/pools", {
				status: "pending",
				location: { pathname: "/data", searchStr: "?page=2" },
				resolvedLocation: { pathname: "/pools", searchStr: "" },
			}),
			false,
		);
	});
});

describe("PoolBoard 等待态渲染", () => {
	const emptyBoard = {
		owners: [],
		pendingImports: 0,
		pools: POOLS,
		q: "",
		selected: "external",
		list: {
			tab: "members" as const,
			table: tablePage([], 0, pageAt(0, 1)),
		},
	};

	const populatedBoard = {
		owners: [],
		pendingImports: 2,
		pools: POOLS,
		q: "",
		selected: "external",
		list: {
			tab: "members" as const,
			table: tablePage(
				[
					{
						personId: "P1",
						name: "林示例",
						curDept: "",
						curTitle: "",
						curLevel: "",
						recentCompany: "示例科技",
						recentTitle: "工程师",
						ownerId: null,
						ownerName: "",
						ownerProtected: false,
						lastTouchedAt: "2026-11-18",
						talentType: "外部候选人",
						touchIntent: "开放可聊",
						nextFollowUpAt: null,
						latestNotes: "",
					},
				],
				1,
				pageAt(1, 1),
			),
		},
	};

	test("只读账号可打开候选人抽屉，页面隐藏维护操作和作业待办", async () => {
		const html = await renderAt(
			"/pools",
			() => (
				<PoolBoard
					board={populatedBoard}
					actions={NOOP_POOL_ACTIONS}
					target={poolSearch({
						poolId: "external",
						follow: "week",
						sort: "name",
					})}
					today="2026-12-02"
				/>
			),
			{ role: "user", poolAccess: "read" },
		);
		assert.match(html, /href="[^"]*pools\/P1/);
		assert.match(html, /下次跟进：7 天内/);
		assert.match(html, /data-active="true"/);
		assert.match(html, /href="[^"]*\/?\?pool=/);
		assert.doesNotMatch(html, /登记联系|上传简历|导入与确认|池设置/);
	});
	test("全池按「我、今天及逾期」筛选仍是全部候选人视图，显示勾选与上传", async () => {
		const html = await renderAt("/pools", () => (
			<PoolBoard
				actions={NOOP_POOL_ACTIONS}
				board={{ ...populatedBoard, selected: null }}
				target={poolSearch({ owner: "mine", follow: "due" })}
				today="2026-12-02"
			/>
		));
		for (const label of [
			"全部候选人",
			"今天及逾期",
			"选择林示例",
			"上传简历",
			"下次跟进",
			"最近联系",
			'title="2026-11-18"',
			"联系备注",
		])
			assert.ok(html.includes(label), label);
	});
	test("单池待确认导入为空时显示筛选空态", async () => {
		const board = {
			...emptyBoard,
			list: {
				tab: "imports" as const,
				hasActiveImports: false,
				table: tablePage([], 0, pageAt(0, 1)),
			},
		};
		const html = await renderAt("/pools", () => (
			<PoolBoard
				board={board}
				actions={NOOP_POOL_ACTIONS}
				target={poolSearch({
					poolId: "external",
					tab: "imports",
					pendingOnly: true,
				})}
				today="2026-12-02"
			/>
		));
		assert.match(html, /没有要确认的简历/);
		assert.doesNotMatch(html, /还没有上传过简历/);
		assert.equal((html.match(/ui-button-variant-primary/g) ?? []).length, 1);
	});
	test("只读账号打开作业旧链接时回到原池候选人视图", () => {
		for (const restricted of [
			{ tab: "imports" },
			{ owner: "mine" },
			{ pendingOnly: true },
		]) {
			const clean = readOnlyPoolRedirect(
				poolSearch({ poolId: "external", page: 3, ...restricted }),
			);
			assert.deepEqual(clean, poolSearch({ poolId: "external" }));
		}
		assert.equal(readOnlyPoolRedirect(poolSearch({ follow: "due" })), null);
	});
	test("池筛选的地址只接受支持的值，保留合法的待办条件", () => {
		const search = poolSearch({
			owner: "mine",
			pendingOnly: true,
			follow: "due",
			intent: "任意",
			sort: "bogus",
		});
		assert.equal(search.owner, "mine");
		assert.equal(search.pendingOnly, true);
		assert.equal(search.follow, "due");
		assert.equal(search.intent, undefined);
		assert.equal(search.sort, undefined);
	});
	test("空态切换导入视图等待时不卸载空态，也不闪出旧表头和骨架行", async () => {
		const html = await renderAt("/pools", () => (
			<PoolBoard
				actions={NOOP_POOL_ACTIONS}
				target={poolSearch({ tab: "imports" })}
				board={emptyBoard}
				pending
				today="2026-12-02"
			/>
		));
		assert.match(html, /池里还没有候选人/);
		assert.doesNotMatch(html, /<table\b/);
		assert.doesNotMatch(html, /下次跟进/);
		assert.match(html, /aria-busy="true"/);
		assert.match(html, /ui-empty/);
		assert.match(
			html,
			/<button[^>]*\bdisabled=""[^>]*\baria-disabled="true"[^>]*>[\s\S]*?上传简历<\/button>/,
		);
		assert.match(html, /导入与确认/);
	});

	test("等待更新时保留表和分页，暂停动作，已加载的分页使用原池和原搜索词", async () => {
		const board = {
			...populatedBoard,
			q: "已加载的搜索词",
			list: {
				...populatedBoard.list,
				table: tablePage(populatedBoard.list.table.rows, 51, pageAt(51, 1)),
			},
		};
		const html = await renderAt("/pools", () => (
			<PoolBoard
				actions={NOOP_POOL_ACTIONS}
				board={board}
				pending
				target={poolSearch({ poolId: "second" })}
				today="2026-12-02"
			/>
		));
		assert.match(html, /合成目标人才池/);
		assert.match(html, /林示例/);
		assert.doesNotMatch(html, /ui-skeleton/);
		assert.match(html, /<table[^>]*\binert=""/);
		const pager =
			html.match(/<nav aria-label="翻页"[^>]*>(.*?)<\/nav>/)?.[1] ?? "";
		const next = pager.match(/<a [^>]*aria-label="下一页"[^>]*>/)?.[0] ?? "";
		assert.match(next, /aria-disabled="true"/);
		assert.match(next, /tabindex="0"/);
		assert.doesNotMatch(next, /\bhref=/);

		const ready = await renderAt("/pools", () => (
			<PoolBoard actions={NOOP_POOL_ACTIONS} board={board} today="2026-12-02" />
		));
		const links = [...ready.matchAll(/href="([^"]+)"/g)].map(
			([, href]) =>
				new URL(href?.replaceAll("&amp;", "&") ?? "", "https://test.invalid"),
		);
		const pages = links.filter((link) => link.searchParams.get("page") === "2");
		assert.ok(pages.length > 0);
		for (const link of pages) {
			assert.equal(link.searchParams.get("poolId"), "external");
			assert.equal(link.searchParams.get("q"), "已加载的搜索词");
			assert.equal(link.searchParams.get("tab"), null);
		}
	});

	test("目标地址省略池时立即切到全部候选人，左栏第一项高亮", async () => {
		const html = await renderAt("/pools", () => (
			<PoolBoard
				actions={NOOP_POOL_ACTIONS}
				board={{
					...populatedBoard,
					selected: "second",
					pools: [...POOLS].reverse(),
				}}
				pending
				target={poolSearch({})}
				today="2026-12-02"
			/>
		));
		assert.match(html, /<h1[^>]*>全部候选人<\/h1>/);
		const current = [
			...html.matchAll(/<a[^>]*aria-current="page"[^>]*>.*?<\/a>/g),
		].map(([a]) => visibleText(a));
		assert.deepEqual(current, ["全部候选人"]);
	});

	test("看全部候选人时上传简历落到默认池，不按名字取第一个池", () => {
		assert.equal(defaultUploadPool([...POOLS].reverse())?.id, "external");
		assert.equal(
			defaultUploadPool(POOLS.filter((p) => p.id !== "external"))?.id,
			"second",
		);
	});

	test("同表翻页期间保留原表与已加载的行", async () => {
		const html = await renderAt("/pools", () => (
			<PoolBoard
				actions={NOOP_POOL_ACTIONS}
				target={poolSearch({ page: 2 })}
				board={populatedBoard}
				pending
				today="2026-12-02"
			/>
		));
		assert.match(html, /示例科技 · 工程师/);
		assert.doesNotMatch(html, /ui-skeleton/);
		assert.match(html, /林示例/);
		assert.match(html, /\binert=""/);
	});

	test("空态与多条待确认导入记录均遵守每屏唯一主按钮，搜索无结果给出清除搜索", async () => {
		const emptyHtml = await renderAt("/pools", () => (
			<PoolBoard
				actions={NOOP_POOL_ACTIONS}
				board={emptyBoard}
				today="2026-12-02"
			/>
		));
		assert.equal(
			(emptyHtml.match(/ui-button-variant-primary/g) ?? []).length,
			1,
		);

		const importsBoard = {
			owners: [],
			pendingImports: 2,
			pools: POOLS,
			q: "",
			selected: null,
			list: {
				tab: "imports" as const,
				hasActiveImports: false,
				table: tablePage(
					[
						{
							id: "i1",
							filename: "a.pdf",
							status: "review",
							message: "请核对",
							person_id: null,
							pool_id: "external",
						},
						{
							id: "i2",
							filename: "b.pdf",
							status: "review",
							message: "请核对",
							person_id: null,
							pool_id: "second",
						},
					],
					2,
					pageAt(2, 1),
				),
			},
		};
		const importsHtml = await renderAt("/pools", () => (
			<PoolBoard
				actions={NOOP_POOL_ACTIONS}
				board={importsBoard}
				today="2026-12-02"
			/>
		));
		assert.equal(
			(importsHtml.match(/ui-button-variant-primary/g) ?? []).length,
			1,
		);
		assert.equal(
			(importsHtml.match(/ui-button-variant-fill/g) ?? []).length,
			2,
		);
		assert.match(importsHtml, /href="[^"]*\/pools\/imports\/i1"/);
		assert.deepEqual(
			[
				...importsHtml.matchAll(
					/<td[^>]*data-label="人才池"[^>]*>(.*?)<\/td>/g,
				),
			].map(([, cell = ""]) => visibleText(cell)),
			["外部人才池", "合成目标人才池"],
		);
		const onePoolHtml = await renderAt("/pools", () => (
			<PoolBoard
				actions={NOOP_POOL_ACTIONS}
				board={{ ...importsBoard, pools: POOLS.slice(0, 1) }}
				today="2026-12-02"
			/>
		));
		assert.doesNotMatch(onePoolHtml, /人才池<\/th>|data-label="人才池"/);

		const searchEmptyHtml = await renderAt("/pools", () => (
			<PoolBoard
				actions={NOOP_POOL_ACTIONS}
				board={{ ...emptyBoard, q: "不存在" }}
				today="2026-12-02"
			/>
		));
		assert.match(searchEmptyHtml, /没有符合的候选人/);
		assert.match(searchEmptyHtml, /清除搜索/);
	});
});

describe("TermTable 等待态渲染", () => {
	const emptyTable = tablePage([], 0, pageAt(0, 1));
	const populatedTable = tablePage(
		[
			{
				canonical: "推荐系统",
				people: 12,
				parent: null,
				aliases: ["召回"],
				pending: false,
			},
		],
		1,
		pageAt(1, 1),
	);

	test("空态切换「不是能力」等待时不闪出旧表头骨架", async () => {
		const html = await renderAt("/terms", () => (
			<TermTable
				activeExcluded
				excluded={false}
				pending
				q=""
				rejudge={() => {}}
				selected={undefined}
				table={emptyTable}
			/>
		));
		assert.match(html, /还没有标签/);
		assert.doesNotMatch(html, /<table\b/);
		assert.match(html, /aria-busy="true"/);
		assert.match(html, /role="tab" aria-selected="true"[^>]*>不是能力</);
	});

	test("非空表跨视图切换时保留原表与已加载的行", async () => {
		const html = await renderAt("/terms", () => (
			<TermTable
				activeExcluded
				excluded={false}
				pending
				q=""
				rejudge={() => {}}
				selected={undefined}
				table={populatedTable}
			/>
		));
		assert.match(html, /推荐系统/);
		assert.doesNotMatch(html, /ui-skeleton/);
		assert.match(html, /\binert=""/);
	});
});

describe("管理列表等待态样式与参数规范", () => {
	test("table.css 对等待中的 inert 表格在 200ms 后轻度调暗", () => {
		const css = readFileSync(
			resolve(ROOT, "src/components/ui/table.css"),
			"utf8",
		);
		const inertRule = /table\[inert\]\s*\{([^{}]*)\}/.exec(css)?.[1] ?? "";
		assert.match(inertRule, /opacity:\s*0\.6;/);
		assert.match(inertRule, /transition-delay:\s*200ms;/);
	});

	test("listSearchParams 统一裁剪空白搜索词并规范页码", () => {
		assert.deepEqual(listSearchParams({ q: "  推荐  ", page: "2" }), {
			q: "推荐",
			page: 2,
		});
		assert.deepEqual(listSearchParams({ q: "   ", page: "1" }), {
			q: "",
			page: undefined,
		});
	});
});
