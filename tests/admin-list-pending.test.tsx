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
import { abilitiesOf, isAdmin, type PoolAccess } from "#/kernel/auth";
import { ALL_MODULES } from "#/kernel/modules";
import { pageAt, tablePage } from "#/kernel/paging";
import {
	isListPending,
	listSearchParams,
} from "#/routes/-components/admin-page";
import {
	candidateSearch,
	readOnlyCandidateRedirect,
} from "#/routes/-lib/candidate-search";
import {
	type CandidateActions,
	CandidateBoard,
} from "#/routes/candidates/-components/candidate-board";
import { TermTable } from "#/routes/terms/-components/term-table";
import { visibleText } from "./render";

const ROOT = resolve(import.meta.dirname, "..");

const NOOP_ACTIONS: CandidateActions = {
	loadAssignees: async () => [],
	assignOwners: async (people) => ({ updated: people.length, skipped: 0 }),
	decide: async () => {},
	upload: async () => {},
	draftTouch: async (_person, text, today) => ({ touched: today, notes: text }),
	recordTouch: async () => {},
	refresh: () => {},
};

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
		copilot: false,
		abilities: abilitiesOf(account, ALL_MODULES),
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
			isListPending("/candidates", {
				status: "pending",
				location: { pathname: "/candidates", searchStr: "?tab=imports" },
				resolvedLocation: { pathname: "/candidates", searchStr: "" },
			}),
			true,
		);
	});

	test("已完成、原地刷新（轮询 invalidate）、打开详情或切去别页都返回 false", () => {
		assert.equal(
			isListPending("/candidates", {
				status: "idle",
				location: { pathname: "/candidates", searchStr: "?tab=imports" },
				resolvedLocation: { pathname: "/candidates", searchStr: "" },
			}),
			false,
		);
		assert.equal(
			isListPending("/candidates", {
				status: "pending",
				location: { pathname: "/candidates", searchStr: "?tab=imports" },
				resolvedLocation: {
					pathname: "/candidates",
					searchStr: "?tab=imports",
				},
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
			isListPending("/candidates", {
				status: "pending",
				location: { pathname: "/data", searchStr: "?page=2" },
				resolvedLocation: { pathname: "/candidates", searchStr: "" },
			}),
			false,
		);
	});
});

describe("外部人才库等待态渲染", () => {
	const emptyBoard = {
		owners: [],
		pendingImports: 0,
		q: "",
		list: {
			tab: "members" as const,
			table: tablePage([], 0, pageAt(0, 1)),
		},
	};

	const populatedBoard = {
		owners: [],
		pendingImports: 2,
		q: "",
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

	test("只读账号可打开候选人抽屉，页面隐藏维护操作和导入页签", async () => {
		const html = await renderAt(
			"/candidates",
			() => (
				<CandidateBoard
					actions={NOOP_ACTIONS}
					board={populatedBoard}
					search={candidateSearch({ follow: "week", sort: "name" })}
					today="2026-12-02"
				/>
			),
			{ role: "user", poolAccess: "read" },
		);
		assert.match(html, /<h1[^>]*>外部人才库<\/h1>/);
		assert.match(html, /href="[^"]*candidates\/P1/);
		assert.match(html, /下次跟进：7 天内/);
		assert.doesNotMatch(html, /登记联系|上传简历|导入与确认|role="tab"/);
	});
	test("按「我、今天及逾期」筛选仍是全部候选人页签，显示勾选与上传", async () => {
		const html = await renderAt("/candidates", () => (
			<CandidateBoard
				actions={NOOP_ACTIONS}
				board={populatedBoard}
				search={candidateSearch({ owner: "mine", follow: "due" })}
				today="2026-12-02"
			/>
		));
		for (const label of [
			"全部候选人",
			"导入与确认",
			"今天及逾期",
			"选择林示例",
			"上传简历",
			"下次跟进",
			"最近联系",
			'title="2026-11-18"',
			"联系备注",
		])
			assert.ok(html.includes(label), label);
		assert.match(visibleText(html), /导入与确认\s*2/, "待确认数跟在页签后");
		assert.doesNotMatch(html, /人才池|池设置|在此池中搜人/);
	});
	test("待确认导入为空时显示筛选空态", async () => {
		const board = {
			...emptyBoard,
			list: {
				tab: "imports" as const,
				hasActiveImports: false,
				table: tablePage([], 0, pageAt(0, 1)),
			},
		};
		const html = await renderAt("/candidates", () => (
			<CandidateBoard
				actions={NOOP_ACTIONS}
				board={board}
				search={candidateSearch({ tab: "imports", pendingOnly: true })}
				today="2026-12-02"
			/>
		));
		assert.match(html, /没有要确认的简历/);
		assert.doesNotMatch(html, /还没有上传过简历/);
		assert.equal((html.match(/ui-button-variant-primary/g) ?? []).length, 1);
	});
	test("只读账号打开导入或「我的」旧链接时回到全部候选人", () => {
		for (const restricted of [
			{ tab: "imports" },
			{ owner: "mine" },
			{ pendingOnly: true },
		]) {
			const clean = readOnlyCandidateRedirect(
				candidateSearch({ page: 3, ...restricted }),
			);
			assert.deepEqual(clean, candidateSearch({}));
		}
		assert.equal(
			readOnlyCandidateRedirect(candidateSearch({ follow: "due" })),
			null,
		);
	});
	test("地址只接受支持的值，保留合法的待办条件，丢弃不认识的参数", () => {
		const search = candidateSearch({
			owner: "mine",
			pendingOnly: true,
			follow: "due",
			intent: "任意",
			sort: "bogus",
			view: "kanban",
		});
		assert.equal(search.owner, "mine");
		assert.equal(search.pendingOnly, true);
		assert.equal(search.follow, "due");
		assert.equal(search.intent, undefined);
		assert.equal(search.sort, undefined);
		assert.ok(!("view" in search));
	});
	test("空态切换导入页签等待时不卸载空态，也不闪出旧表头和骨架行", async () => {
		const html = await renderAt("/candidates", () => (
			<CandidateBoard
				actions={NOOP_ACTIONS}
				board={emptyBoard}
				pending
				search={candidateSearch({ tab: "imports" })}
				today="2026-12-02"
			/>
		));
		assert.match(html, /外部人才库里还没有候选人/);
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

	test("等待更新时保留表和分页，暂停动作，已加载的分页沿用原搜索词", async () => {
		const board = {
			...populatedBoard,
			q: "已加载的搜索词",
			list: {
				...populatedBoard.list,
				table: tablePage(populatedBoard.list.table.rows, 51, pageAt(51, 1)),
			},
		};
		const html = await renderAt("/candidates", () => (
			<CandidateBoard
				actions={NOOP_ACTIONS}
				board={board}
				pending
				search={candidateSearch({ q: "已加载的搜索词" })}
				today="2026-12-02"
			/>
		));
		assert.match(html, /林示例/);
		assert.doesNotMatch(html, /ui-skeleton/);
		assert.match(html, /<table[^>]*\binert=""/);
		const pager =
			html.match(/<nav aria-label="翻页"[^>]*>(.*?)<\/nav>/)?.[1] ?? "";
		const next = pager.match(/<a [^>]*aria-label="下一页"[^>]*>/)?.[0] ?? "";
		assert.match(next, /aria-disabled="true"/);
		assert.match(next, /tabindex="0"/);
		assert.doesNotMatch(next, /\bhref=/);

		const ready = await renderAt("/candidates", () => (
			<CandidateBoard
				actions={NOOP_ACTIONS}
				board={board}
				search={candidateSearch({ q: "已加载的搜索词" })}
				today="2026-12-02"
			/>
		));
		const links = [...ready.matchAll(/href="([^"]+)"/g)].map(
			([, href]) =>
				new URL(href?.replaceAll("&amp;", "&") ?? "", "https://test.invalid"),
		);
		const pages = links.filter((link) => link.searchParams.get("page") === "2");
		assert.ok(pages.length > 0);
		for (const link of pages) {
			assert.equal(link.pathname, "/candidates");
			assert.equal(link.searchParams.get("q"), "已加载的搜索词");
			assert.equal(link.searchParams.get("tab"), null);
		}
	});

	test("同表翻页期间保留原表与已加载的行", async () => {
		const html = await renderAt("/candidates", () => (
			<CandidateBoard
				actions={NOOP_ACTIONS}
				board={populatedBoard}
				pending
				search={candidateSearch({ page: 2 })}
				today="2026-12-02"
			/>
		));
		assert.match(html, /示例科技 · 工程师/);
		assert.doesNotMatch(html, /ui-skeleton/);
		assert.match(html, /林示例/);
		assert.match(html, /\binert=""/);
	});

	test("空态与多条待确认导入记录均遵守每屏唯一主按钮，指定组织可见的简历标出组织", async () => {
		const emptyHtml = await renderAt("/candidates", () => (
			<CandidateBoard
				actions={NOOP_ACTIONS}
				board={emptyBoard}
				search={candidateSearch({})}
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
			q: "",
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
							visibility: "public" as const,
							org_path: null,
						},
						{
							id: "i2",
							filename: "b.pdf",
							status: "review",
							message: "请核对",
							person_id: null,
							visibility: "org" as const,
							org_path: "合成科技>技术中心",
						},
					],
					2,
					pageAt(2, 1),
				),
			},
		};
		const importsHtml = await renderAt("/candidates", () => (
			<CandidateBoard
				actions={NOOP_ACTIONS}
				board={importsBoard}
				search={candidateSearch({ tab: "imports" })}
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
		assert.match(importsHtml, /href="[^"]*\/candidates\/imports\/i1"/);
		const rows = importsHtml.split("<tr").slice(2).map(visibleText);
		assert.doesNotMatch(rows[0] ?? "", /可见/);
		assert.match(rows[1] ?? "", /仅技术中心可见/);
		assert.doesNotMatch(importsHtml, /人才池/);

		const searchEmptyHtml = await renderAt("/candidates", () => (
			<CandidateBoard
				actions={NOOP_ACTIONS}
				board={{ ...emptyBoard, q: "不存在" }}
				search={candidateSearch({ q: "不存在" })}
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
