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
import { renderToStaticMarkup } from "react-dom/server";
import { PoolPermissions } from "#/components/pool-permissions";
import { pageAt, tablePage } from "#/lib/paging";
import {
	isListPending,
	listSearchParams,
} from "#/routes/-components/admin-page";
import { type PoolActions, PoolBoard } from "#/routes/pools/-pool-board";
import { poolSearch, readOnlyPoolRedirect } from "#/routes/pools/-search";
import { TermTable } from "#/routes/terms/-components/term-table";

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
	{
		id: "external",
		name: "外部人才池",
		org_path: null,
		created: "2026-10-01",
		creator: "系统",
		members: 1,
	},
	{
		id: "second",
		name: "合成目标人才池",
		org_path: null,
		created: "2026-10-01",
		creator: "系统",
		members: 0,
	},
];

const COUNTS = { totalMembers: 1, dueFollow: 1, pendingImports: 2 };

async function renderAt(
	path: string,
	element: () => React.ReactNode,
	user = { admin: true, poolAccess: "operate" },
) {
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
		<PoolPermissions
			value={{
				operate: user.poolAccess === "operate",
				assist: false,
				viewerId: "test-viewer",
			}}
		>
			<RouterProvider router={router} />
		</PoolPermissions>,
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
		summary: {
			total: 0,
			mine: 0,
			unassigned: 0,
			dueFollow: 0,
			activeIntent: 0,
		},
		counts: { totalMembers: 0, dueFollow: 0, pendingImports: 0 },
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
		summary: {
			total: 0,
			mine: 0,
			unassigned: 0,
			dueFollow: 0,
			activeIntent: 0,
		},
		counts: COUNTS,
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
						company: "示例科技",
						title: "工程师",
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
					target={poolSearch({ mine: undefined, follow: "week", sort: "name" })}
				/>
			),
			{ admin: false, poolAccess: "read" },
		);
		assert.match(html, /href="[^"]*pools\/P1/);
		assert.match(html, /7 天内跟进/);
		assert.match(html, /data-active="true"/);
		assert.match(html, /href="[^"]*\/?\?pool=/);
		assert.doesNotMatch(
			html,
			/登记联系|上传简历|导入与确认|待我跟进|管理人才池|我跟进的/,
		);
	});
	test("全池待跟进视图显示范围、勾选与上传", async () => {
		const html = await renderAt("/pools", () => (
			<PoolBoard
				actions={NOOP_POOL_ACTIONS}
				board={{ ...populatedBoard, selected: null }}
				target={poolSearch({ all: true, owner: "mine", follow: "due" })}
			/>
		));
		for (const label of [
			"待我跟进",
			"选择林示例",
			"上传简历",
			"跟进进度",
			"最近联系 2026-11-18",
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
			/>
		));
		assert.match(html, /没有匹配的导入记录/);
		assert.doesNotMatch(html, /还没有导入记录/);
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
		assert.equal(
			readOnlyPoolRedirect(poolSearch({ all: true, follow: "due" })),
			null,
		);
	});
	test("池筛选的地址只接受支持的值，保留合法的待办条件", () => {
		const search = poolSearch({
			all: true,
			owner: "mine",
			pendingOnly: true,
			follow: "due",
			intent: "任意",
			sort: "bogus",
		});
		assert.equal(search.all, true);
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
				target={poolSearch({ poolId: "second", tab: "imports" })}
				board={emptyBoard}
				pending
			/>
		));
		assert.match(html, /池内还没有候选人/);
		assert.doesNotMatch(html, /<table\b/);
		assert.doesNotMatch(html, /跟进进度/);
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
				target={poolSearch({ poolId: "second", tab: "imports" })}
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
			<PoolBoard actions={NOOP_POOL_ACTIONS} board={board} />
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

	test("目标地址省略池时，主标题立即切回可访问的默认池", async () => {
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
			/>
		));
		assert.match(html, /<h1[^>]*>外部人才池<\/h1>/);
	});

	test("同表翻页期间保留原表与已加载的行", async () => {
		const html = await renderAt("/pools", () => (
			<PoolBoard
				actions={NOOP_POOL_ACTIONS}
				target={poolSearch({ page: 2 })}
				board={populatedBoard}
				pending
			/>
		));
		assert.match(html, /示例科技 · 工程师/);
		assert.doesNotMatch(html, /ui-skeleton/);
		assert.match(html, /林示例/);
		assert.match(html, /\binert=""/);
	});

	test("空态与多条待确认导入记录均遵守每屏唯一主按钮，搜索无结果给出清除搜索", async () => {
		const emptyHtml = await renderAt("/pools", () => (
			<PoolBoard actions={NOOP_POOL_ACTIONS} board={emptyBoard} />
		));
		assert.equal(
			(emptyHtml.match(/ui-button-variant-primary/g) ?? []).length,
			1,
		);

		const importsBoard = {
			owners: [],
			summary: {
				total: 0,
				mine: 0,
				unassigned: 0,
				dueFollow: 0,
				activeIntent: 0,
			},
			counts: COUNTS,
			pools: POOLS,
			q: "",
			selected: "external",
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
						},
						{
							id: "i2",
							filename: "b.pdf",
							status: "review",
							message: "请核对",
							person_id: null,
						},
					],
					2,
					pageAt(2, 1),
				),
			},
		};
		const importsHtml = await renderAt("/pools", () => (
			<PoolBoard actions={NOOP_POOL_ACTIONS} board={importsBoard} />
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

		const searchEmptyHtml = await renderAt("/pools", () => (
			<PoolBoard
				actions={NOOP_POOL_ACTIONS}
				board={{ ...emptyBoard, q: "不存在" }}
			/>
		));
		assert.match(searchEmptyHtml, /没有匹配的候选人/);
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
				children: 2,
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
		assert.match(
			html,
			/data-pressed=""[^>]*aria-pressed="true"[^>]*aria-label="不是能力"/,
		);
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
