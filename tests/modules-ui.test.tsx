import "./dom";
import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import type { ReactNode } from "react";
import type { Root } from "react-dom/client";
import type { PoolAccess } from "#/kernel/auth";
import type { HistoryItem, HistoryPage } from "#/kernel/history";
import type { ModuleSet } from "#/kernel/modules";
import type { CopilotPageContext } from "#/kernel/workspace-ops";

const { MotionGlobalConfig } = await import("motion/react");
// happy-dom 的动画不会结束，卸载弹窗时取消动画会抛未处理的拒绝。
MotionGlobalConfig.skipAnimations = true;

const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { renderToStaticMarkup } = await import("react-dom/server");
const { isNotFound, useLocation } = await import("@tanstack/react-router");
const { WorkspaceContextProvider } = await import(
	"#/components/workspace-context"
);
const { Roster } = await import("#/components/roster-cells");
const { PersonDetail } = await import("#/components/person-detail");
const { abilitiesOf } = await import("#/kernel/auth");
const { internalWordsIn } = await import("#/kernel/internal-words");
const { deploymentOf, EDITION_MANIFEST } = await import("#/kernel/modules");
const { pageAt, tablePage } = await import("#/kernel/paging");
const { AccountMenu } = await import("#/routes/-components/account-menu");
const { NavContent } = await import("#/routes/-components/nav-content");
const { StaticHistory } = await import("#/routes/-lib/history");
const { TokenDialog } = await import("#/routes/-components/token-dialog");
const { AccountsPage } = await import(
	"#/routes/accounts/-components/accounts-page"
);
const { AuditTable } = await import("#/routes/audit/-components/audit-table");
const { LoginScreen } = await import("#/routes/login/-components/login-screen");
const { Route: candidatesRoute } = await import("#/routes/candidates/route");
const { CandidateMembers } = await import(
	"#/routes/candidates/-components/candidate-members"
);
const { Route: importRoute } = await import(
	"#/routes/candidates_.imports.$taskId/route"
);
const { PeopleTable } = await import("#/routes/data/-components/people-table");
const { Route: followUpsRoute } = await import("#/routes/follow-ups/route");
const { FollowUpsTable } = await import(
	"#/routes/follow-ups/-components/follow-ups-table"
);
const { Route: listRoute } = await import("#/routes/lists/$listId/route");
const { Route: listsRoute } = await import("#/routes/lists/index");
const { PersonProfilePage } = await import("#/routes/p/$personId");
const { KeyHelp } = await import("#/routes/s/$turnId/-components/key-help");
const { ResultList } = await import(
	"#/routes/s/$turnId/-components/result-list"
);
const { filterFields } = await import("#/routes/s/$turnId/-lib/filters");
const { activeView } = await import("#/routes/s/$turnId/-lib/view-params");
const { usePicking, usePicks } = await import("#/routes/s/$turnId/-lib/picks");
const { AssemblyCard } = await import(
	"#/routes/tasks/-components/assembly-card"
);
const { TaskBoard } = await import("#/routes/tasks/-components/task-board");
const { deploymentAssembly } = await import("#/capabilities/admin/assembly");
const { withDeployment } = await import("#/platform/runtime/deployment");
const admin = await import("../scripts/design-system/preview/samples/admin");
const { OUTCOME } = await import(
	"../scripts/design-system/preview/samples/people"
);
const { SAMPLE_TODAY, samplePerson } = await import(
	"../scripts/design-system/preview/samples/person"
);
const { Routed } = await import("../scripts/design-system/preview/routed");
const { visibleText } = await import("./render");

const SEARCH = EDITION_MANIFEST.search.modules;
const SOURCING = EDITION_MANIFEST.sourcing.modules;
const WORKBENCH = EDITION_MANIFEST.workbench.modules;
const SEARCH_MCP: ModuleSet = { ...SEARCH, mcp: true };
const POOL_MCP: ModuleSet = { ...SEARCH, pool: true, mcp: true };
const POOL_COPILOT: ModuleSet = { ...SEARCH, pool: true, copilot: true };

const deployed = (modules: ModuleSet) => deploymentOf(modules);

/** 默认用管理员，验证管理员也越不过部署上限。 */
function userIn(
	modules: ModuleSet,
	account: { role: string; poolAccess: PoolAccess } = {
		role: "admin",
		poolAccess: "operate",
	},
) {
	const abilities = abilitiesOf(account, modules);
	return {
		id: "viewer",
		name: "演示管理员",
		username: "admin",
		admin: account.role === "admin",
		abilities,
		touchAssist: false,
		copilot: abilities["copilot:use"],
		orgs: ["示例科技"],
	};
}

function html(
	modules: ModuleSet,
	node: ReactNode,
	url = "/",
	account?: { role: string; poolAccess: PoolAccess },
) {
	return renderToStaticMarkup(
		<Routed
			deployment={deployed(modules)}
			root={{ user: userIn(modules, account) }}
			url={url}
		>
			{node}
		</Routed>,
	);
}

const seen = (
	modules: ModuleSet,
	node: ReactNode,
	url?: string,
	account?: { role: string; poolAccess: PoolAccess },
) => visibleText(html(modules, node, url, account));

let mounted: Root[] = [];
afterEach(async () => {
	await act(async () => {
		for (const root of mounted) root.unmount();
	});
	mounted = [];
	document.body.innerHTML = "";
});

async function mount(
	modules: ModuleSet,
	node: ReactNode,
	account?: { role: string; poolAccess: PoolAccess },
	url = "/",
) {
	const host = document.createElement("div");
	document.body.append(host);
	const root = createRoot(host);
	mounted.push(root);
	await act(async () => {
		root.render(
			<Routed
				deployment={deployed(modules)}
				root={{ user: userIn(modules, account) }}
				url={url}
			>
				{node}
			</Routed>,
		);
	});
	return host;
}

const FIRST = OUTCOME.results[0]?.person ?? assert.fail("示例名单为空");

/** 先选中第一个人：能选人的形态应浮起已选工具条。 */
function Results() {
	const picks = usePicks("t1", OUTCOME);
	const picked = new Map([
		[FIRST.personId, { personId: FIRST.personId, name: FIRST.name, rank: 1 }],
	]);
	return (
		<ResultList
			canMore={false}
			failure={null}
			growing={false}
			composer="sentence"
			onChange={() => {}}
			onEditQuery={() => {}}
			onMore={() => {}}
			onReviseQuery={() => {}}
			outcome={OUTCOME}
			personId={undefined}
			picks={{ ...picks, picked }}
			spec={{ conditions: [] }}
			turnId="t1"
			wait={null}
		/>
	);
}

function SearchKeys() {
	return (
		<KeyHelp
			composer="sentence"
			onClose={() => {}}
			open
			picking={usePicking().enabled}
		/>
	);
}

const EMPLOYEES = admin.PEOPLE_ROWS.filter(
	(row) => row.talentType === "在职员工",
);

const people = (modules: ModuleSet) =>
	seen(
		modules,
		<PeopleTable
			list={tablePage(EMPLOYEES, EMPLOYEES.length, pageAt(EMPLOYEES.length, 1))}
			q=""
			selected={undefined}
			today={SAMPLE_TODAY}
		/>,
		"/data",
	);

const accounts = (modules: ModuleSet) =>
	seen(
		modules,
		<AccountsPage
			actions={{
				create: async () => null,
				orgs: async () => [],
				reset: async () => "",
				setAdmin: async () => {},
				setDisabled: async () => {},
				setPermissions: async () => {},
			}}
			list={tablePage(
				admin.ACCOUNT_ROWS,
				admin.ACCOUNT_ROWS.length,
				pageAt(admin.ACCOUNT_ROWS.length, 1),
			)}
			q=""
			self="admin"
		/>,
		"/accounts",
	);

const EMPLOYEE = samplePerson("T0101") ?? assert.fail("缺少示例员工");

async function accountMenu(modules: ModuleSet) {
	const user = userIn(modules);
	const host = await mount(modules, <AccountMenu user={user} />);
	const trigger = host.querySelector("button") ?? assert.fail("没有账号菜单");
	await act(async () => trigger.click());
	return document.body.textContent ?? "";
}

describe("纯净寻才（search）不留清单、外部人才库与AI 助手的痕迹", () => {
	test("导航只剩搜索、人才目录与系统管理", () => {
		const text = seen(SEARCH, <NavContent />);
		assert.match(text, /新搜索/);
		assert.match(text, /人员总库/);
		for (const gone of ["寻访清单", "外部人才库", "我的跟进", "AI 助手"])
			assert.doesNotMatch(text, new RegExp(gone));
	});

	test("名单没有选择框，选了人也不浮出工具条", () => {
		const markup = html(SEARCH, <Results />, "/s/t1");
		assert.match(visibleText(markup), new RegExp(FIRST.name));
		assert.doesNotMatch(markup, /role="checkbox"/);
		assert.doesNotMatch(markup, /ui-list-view-pick/);
		assert.doesNotMatch(visibleText(markup), /已选|加入清单/);
	});

	test("快捷键说明不提选人", async () => {
		await mount(SEARCH, <SearchKeys />);
		const text = document.body.textContent ?? "";
		assert.match(text, /切换人选/);
		assert.match(text, /关闭正在看的详情/);
		assert.doesNotMatch(text, /选择或取消|连续选择|已选/);
	});

	test("人员总库按任职信息分列，不提简历和跟进", () => {
		const text = people(SEARCH);
		assert.match(text, /员工 部门 岗位与职级 序列/);
		for (const gone of ["人才类型", "求职意向", "下次跟进", "公司"])
			assert.doesNotMatch(text, new RegExp(gone));
		assert.match(
			html(
				SEARCH,
				<PeopleTable
					list={tablePage([], 0, pageAt(0, 1))}
					q=""
					selected={undefined}
					today={SAMPLE_TODAY}
				/>,
				"/data",
			),
			/placeholder="搜索姓名、工号、部门或岗位"/,
		);
	});

	test("完整档案单栏居中，没有空侧栏，页头没有操作", () => {
		const markup = html(
			SEARCH,
			<PersonProfilePage data={EMPLOYEE} today={SAMPLE_TODAY} />,
			"/p/T0101",
		);
		assert.doesNotMatch(markup, /<aside/);
		assert.match(markup, /max-w-page/);
		const text = visibleText(markup);
		assert.doesNotMatch(text, /寻访清单|联系记录/);
		const header = markup.match(/<header[^>]*>[\s\S]*?<\/header>/)?.[0] ?? "";
		assert.doesNotMatch(header, /加入清单|登记联系/);
	});

	test("档案抽屉只有履历时不画页签栏", () => {
		const markup = html(
			SEARCH,
			<PersonDetail data={EMPLOYEE} today={SAMPLE_TODAY} />,
			"/data/T0101",
		);
		assert.doesNotMatch(markup, /role="tablist"/);
		assert.doesNotMatch(visibleText(markup), /寻访清单/);
	});

	test("账号页不出现外部人才库", () => {
		const text = accounts(SEARCH);
		assert.match(text, /数据范围/);
		assert.doesNotMatch(text, /外部人才库/);
	});

	test("审计页空态与搜索提示按启用模块收口，纯净寻才不提简历、清单与跟进", () => {
		const emptyList = tablePage([], 0, pageAt(0, 1));
		const opsSearch = seen(
			SEARCH,
			<AuditTable list={emptyList} q="" view="operations" />,
			"/audit",
		);
		assert.doesNotMatch(opsSearch, /清单|跟进|简历/);
		const accessSearch = html(
			SEARCH,
			<AuditTable list={emptyList} q="" view="access" />,
			"/audit",
		);
		assert.doesNotMatch(visibleText(accessSearch), /打开简历/);
		assert.match(accessSearch, /placeholder="搜索操作方、姓名或工号"/);

		const opsSourcing = seen(
			SOURCING,
			<AuditTable list={emptyList} q="" view="operations" />,
			"/audit",
		);
		assert.match(opsSourcing, /维护寻访清单/);
		assert.doesNotMatch(opsSourcing, /跟进|简历/);

		const opsWorkbench = seen(
			WORKBENCH,
			<AuditTable list={emptyList} q="" view="operations" />,
			"/audit",
		);
		assert.match(opsWorkbench, /维护清单与跟进/);
	});

	test("登录页按实例名展示专属副标题，不设实例名时不留空行", () => {
		const named = renderToStaticMarkup(
			<Routed
				deployment={{
					edition: "search",
					modules: SEARCH,
					instanceName: "网约车",
				}}
				root={{ user: null }}
				url="/login"
			>
				<LoginScreen onSignIn={async () => {}} />
			</Routed>,
		);
		assert.match(visibleText(named), /人才搜索 · 网约车/);
		assert.match(named, /<h1[^>]*>登录人才搜索<\/h1><p[^>]*>网约车<\/p>/);

		const plain = renderToStaticMarkup(
			<Routed
				deployment={{ edition: "search", modules: SEARCH, instanceName: null }}
				root={{ user: null }}
				url="/login"
			>
				<LoginScreen onSignIn={async () => {}} />
			</Routed>,
		);
		assert.doesNotMatch(plain, /<h1[^>]*>登录人才搜索<\/h1><p/);
	});

	test("账号菜单没有访问令牌", async () => {
		const text = await accountMenu(SEARCH);
		assert.match(text, /修改密码/);
		assert.doesNotMatch(text, /访问令牌/);
	});

	test("筛选栏不出现外部人才库的维度，地址里的外部筛选项也会按当前模块收敛", () => {
		const keys = filterFields(OUTCOME.facets, {}, SEARCH).map((f) => f.key);
		for (const gone of ["talentType", "touchIntent", "touchRecency"] as const)
			assert.ok(!keys.includes(gone), gone);
		assert.ok(
			filterFields(OUTCOME.facets, {}, WORKBENCH).some(
				(f) => f.key === "talentType",
			),
		);
		const raw = {
			talentType: ["外部候选人"],
			touchIntent: ["开放可聊"],
			touchRecency: ["一周内"],
			level: ["P6"],
			n: 50,
		};
		assert.deepEqual(activeView(raw, SEARCH), { level: ["P6"], n: 50 });
		assert.deepEqual(activeView(raw, WORKBENCH), raw);
	});
});

describe("只开个人工作台 MCP（search + mcp）", () => {
	test("账号菜单有访问令牌", async () => {
		assert.match(await accountMenu(SEARCH_MCP), /访问令牌/);
	});

	test("令牌只能签只读，不给查看与维护的选项", async () => {
		await mount(SEARCH_MCP, <TokenDialog onClose={() => {}} open />);
		const text = document.body.textContent ?? "";
		assert.match(text, /查人、看档案/);
		assert.match(text, /令牌只能查看/);
		assert.doesNotMatch(text, /查看与维护|寻访清单|跟进/);
		assert.equal(
			document.body.querySelector('[role="radiogroup"][aria-label="权限"]'),
			null,
		);
	});

	test("工作台形态仍可选查看与维护", async () => {
		await mount(WORKBENCH, <TokenDialog onClose={() => {}} open />);
		assert.match(document.body.textContent ?? "", /查看与维护/);
	});

	test("无清单且外部人才库仅只读的账号：令牌收窄为仅查看，不提登记联系或整理清单", async () => {
		await mount(POOL_MCP, <TokenDialog onClose={() => {}} open />, {
			role: "user",
			poolAccess: "read",
		});
		const text = document.body.textContent ?? "";
		assert.match(text, /查人、看外部人才库/);
		assert.match(text, /令牌只能查看/);
		assert.doesNotMatch(text, /查看与维护|登记联系|整理寻访清单/);
		assert.equal(
			document.body.querySelector('[role="radiogroup"][aria-label="权限"]'),
			null,
		);
	});
});

describe("内部寻访（sourcing）", () => {
	test("导航有寻访清单，没有外部人才库与跟进", () => {
		const text = seen(SOURCING, <NavContent />);
		assert.match(text, /寻访清单/);
		assert.doesNotMatch(text, /外部人才库|我的跟进/);
	});

	test("名单可以选人并加入清单", () => {
		const markup = html(SOURCING, <Results />, "/s/t1");
		assert.match(markup, /role="checkbox"/);
		assert.match(visibleText(markup), /已选\s*1\s*人/);
		assert.match(visibleText(markup), /加入清单/);
	});

	test("人员总库与账号页仍是纯内部", () => {
		assert.match(people(SOURCING), /员工 部门 岗位与职级 序列/);
		assert.doesNotMatch(accounts(SOURCING), /外部人才库/);
	});

	test("档案抽屉有寻访清单页签", () => {
		const markup = html(
			SOURCING,
			<PersonDetail data={EMPLOYEE} today={SAMPLE_TODAY} />,
			"/data/T0101",
		);
		assert.match(markup, /role="tablist"/);
		assert.match(visibleText(markup), /寻访清单/);
	});
});

describe("外部人才库加AI 助手（pool + copilot，无清单）", () => {
	test("可以选人交给AI 助手，但没有加入清单", () => {
		const markup = html(POOL_COPILOT, <Results />, "/s/t1");
		assert.match(markup, /role="checkbox"/);
		const text = visibleText(markup);
		assert.match(text, /已选\s*1\s*人/);
		assert.doesNotMatch(text, /加入清单/);
	});

	test("导航保留外部人才库与跟进，助手移至页头", () => {
		const text = seen(
			POOL_COPILOT,
			<WorkspaceContextProvider>
				<NavContent />
			</WorkspaceContextProvider>,
		);
		assert.match(text, /我的跟进 外部人才库/);
		assert.doesNotMatch(text, /AI 助手/);
		assert.doesNotMatch(text, /寻访清单/);
	});

	test("人员总库保留外部人才库的四列", () => {
		assert.match(people(POOL_COPILOT), /人员 人才类型 求职意向 下次跟进/);
	});

	test("外部人才库看板在寻访清单关闭时隐藏加入清单，只读账号不显示复选框", async () => {
		const row = {
			personId: "C01",
			name: "林候选",
			talentType: "外部候选人",
			curDept: "",
			curTitle: "",
			curLevel: "",
			recentCompany: "示例科技",
			recentTitle: "架构师",
			ownerId: "viewer",
			ownerName: "演示管理员",
			ownerProtected: false,
			touchIntent: "开放可聊",
			lastTouchedAt: "2026-12-01",
			nextFollowUpAt: "2026-12-20",
			latestNotes: "约下周沟通",
		};
		const members = {
			tab: "members" as const,
			table: tablePage([row], 1, pageAt(1, 1)),
		};
		const board = { pendingImports: 0, owners: [], q: "", list: members };
		const actions = {
			draftTouch: async () => ({
				touched: SAMPLE_TODAY,
				intent: null,
				nextFollowUp: null,
				notes: "",
			}),
			saveTouch: async () => true,
			decide: async () => {},
			upload: async () => {},
			loadAssignees: async () => [],
			assignOwners: async () => ({ updated: 0, skipped: 0 }),
			refresh: () => {},
		};
		const element = (
			<WorkspaceContextProvider>
				<CandidateMembers
					actions={actions}
					board={board}
					members={members}
					pending={false}
					search={{ page: undefined, q: "", tab: undefined }}
					today={SAMPLE_TODAY}
				/>
			</WorkspaceContextProvider>
		);
		const host = await mount(POOL_COPILOT, element, undefined, "/candidates");
		const checkboxes = host.querySelectorAll<HTMLElement>('[role="checkbox"]');
		assert.ok(checkboxes.length >= 2, "有维护权限时仍可勾选批量分配跟进人");
		await act(async () => {
			checkboxes[1]?.click();
		});
		const toolbarText = document.body.textContent ?? "";
		assert.match(toolbarText, /分配跟进人/);
		assert.doesNotMatch(toolbarText, /加入清单/);

		const readerMarkup = html(POOL_COPILOT, element, "/candidates", {
			role: "user",
			poolAccess: "read",
		});
		assert.doesNotMatch(readerMarkup, /role="checkbox"/);
		assert.doesNotMatch(visibleText(readerMarkup), /加入清单/);
	});

	test("我的跟进在寻访清单关闭时隐藏寻访清单列，完整工作台保留", () => {
		const row = {
			personId: "C01",
			name: "林候选",
			talentType: "外部候选人",
			curDept: "",
			curTitle: "",
			curLevel: "",
			recentCompany: "示例科技",
			recentTitle: "架构师",
			ownerId: "viewer",
			ownerName: "演示管理员",
			ownerProtected: false,
			touchIntent: "开放可聊",
			lastTouchedAt: "2026-12-01",
			nextFollowUpAt: "2026-12-20",
			latestNotes: "约下周沟通",
			lists: [{ id: "L1", name: "核心储备", stage: "待评估" as const }],
		};
		const table = tablePage([row], 1, pageAt(1, 1));
		const actions = {
			draftTouch: async () => ({
				touched: SAMPLE_TODAY,
				intent: null,
				nextFollowUp: null,
				notes: "",
			}),
			saveTouch: async () => true,
			refresh: () => {},
		};
		const element = (
			<Roster
				refresh={() => {}}
				saveTouch={async () => true}
				today={SAMPLE_TODAY}
			>
				<FollowUpsTable
					actions={actions}
					pending={false}
					search={{ view: "owned" }}
					table={table}
				/>
			</Roster>
		);
		const withoutSourcing = seen(POOL_COPILOT, element, "/follow-ups");
		assert.match(withoutSourcing, /林候选/);
		assert.doesNotMatch(withoutSourcing, /寻访清单|核心储备/);
		assert.match(seen(WORKBENCH, element, "/follow-ups"), /寻访清单.*核心储备/);
	});
});

describe("关闭的模块直接不存在", () => {
	const guards = [
		["外部人才库", candidatesRoute, "pool"],
		["确认简历", importRoute, "pool"],
		["我的跟进", followUpsRoute, "pool"],
		["寻访清单", listsRoute, "sourcing"],
		["清单详情", listRoute, "sourcing"],
	] as const;

	const enter = (
		route: { options: { beforeLoad?: unknown } },
		modules: ModuleSet,
	) => {
		const beforeLoad = route.options.beforeLoad as (ctx: unknown) => unknown;
		try {
			beforeLoad({
				context: { deployment: deployed(modules), user: userIn(modules) },
				search: {},
			});
			return "entered";
		} catch (error) {
			return isNotFound(error) ? "not-found" : "redirected";
		}
	};

	for (const [name, route, module] of guards)
		test(`${name}：声明模块归属并在关闭时 404、开启时照常进入`, () => {
			assert.equal(route.options.staticData?.module, module);
			assert.equal(
				enter(route, { ...WORKBENCH, [module]: false, copilot: false }),
				"not-found",
			);
			assert.equal(enter(route, WORKBENCH), "entered");
		});
});

describe("任务页的系统装配", () => {
	test("纯净寻才只列内核任务与能力，说的都是业务用语", () => {
		const assembly = withDeployment("search", deploymentAssembly);
		assert.equal(assembly.editionLabel, "纯净寻才");
		assert.deepEqual(
			assembly.modules.filter((m) => m.enabled),
			[],
		);
		assert.ok(!assembly.queues.includes("简历导入"));
		assert.deepEqual(
			assembly.capabilities.map((c) => c.label),
			["AI 搜索", "经历解析", "技能词典整理"],
		);
		const text = visibleText(
			renderToStaticMarkup(<AssemblyCard assembly={assembly} />),
		);
		assert.match(text, /系统装配 纯净寻才/);
		assert.match(text, /只保留人才搜索/);
		assert.match(
			text,
			/未启用 寻访协作 外部人才库与跟进 站内 AI 助手 个人工作台 MCP/,
		);
		assert.deepEqual(internalWordsIn(text), []);
	});

	test("工作台列出简历导入与AI 助手的接通状态", () => {
		const assembly = withDeployment("workbench", deploymentAssembly);
		assert.ok(assembly.queues.includes("简历导入"));
		assert.deepEqual(assembly.capabilities.map((c) => c.label).slice(-2), [
			"简历解析",
			"AI 助手",
		]);
		const markup = html(
			WORKBENCH,
			<TaskBoard
				assembly={assembly}
				busy={false}
				judge="off"
				lanes={admin.TASK_LANES}
				onDone={() => {}}
			/>,
			"/tasks",
		);
		const card = visibleText(
			renderToStaticMarkup(<AssemblyCard assembly={assembly} />),
		);
		assert.ok(visibleText(markup).startsWith(card));
		assert.deepEqual(internalWordsIn(card), []);
	});
});

const { HomeScreen } = await import("#/routes/-components/home-screen");
const { PageHeader } = await import("#/routes/-components/page-header");
const { AppShell } = await import("#/routes/-components/app-shell");
const { navPrefsOf } = await import("#/routes/-lib/nav-prefs");

test("首页与页头随账号能力切换，首页不放助手开关，快捷跳转始终可用", () => {
	for (const modules of [SEARCH, POOL_COPILOT, WORKBENCH]) {
		const home = (asked?: "keyword") =>
			html(
				modules,
				<WorkspaceContextProvider>
					<NavContent />
					<HomeScreen
						asked={asked}
						understanding
						error={null}
						onQuery={() => true}
					/>
				</WorkspaceContextProvider>,
			);
		const initial = home();
		assert.match(initial, /aria-label="快捷跳转与搜索"/);
		assert.doesNotMatch(initial, /整理助手/);
		assert.match(
			initial,
			modules.copilot ? /搜索方式：AI 助手/ : /搜索方式：AI 搜索/,
		);
		assert.doesNotMatch(
			initial,
			/aria-label="AI 助手"/,
			"首页只有中间那一个输入框，页头不再放助手开关",
		);
		assert.equal(
			html(
				modules,
				<WorkspaceContextProvider>
					<PageHeader title="人才搜索" />
				</WorkspaceContextProvider>,
				"/s/t1",
			).includes('aria-label="AI 助手"'),
			modules.copilot,
		);
		assert.match(home("keyword"), /搜索方式：关键词搜索/);
	}
	assert.doesNotMatch(
		html(
			POOL_COPILOT,
			<WorkspaceContextProvider>
				<PageHeader title="人才搜索" />
			</WorkspaceContextProvider>,
			"/s/t1",
			{ role: "user", poolAccess: "read" },
		),
		/AI 助手/,
	);
});

test("助手开关与详情路由互不干扰；首页即使记着展开也不出现侧栏", async () => {
	const host = await mount(
		WORKBENCH,
		<WorkspaceContextProvider>
			<PageHeader title="搜索" />
		</WorkspaceContextProvider>,
		undefined,
		"/s/t1",
	);
	const toggle = host.querySelector<HTMLButtonElement>(
		'button[aria-label="AI 助手"]',
	);
	assert.ok(toggle);
	await act(async () => toggle.click());
	assert.equal(toggle.getAttribute("aria-pressed"), "true");
	const shell = (url: string) =>
		renderToStaticMarkup(
			<Routed
				url={url}
				root={{ nav: navPrefsOf("a=1&aw=460"), user: userIn(WORKBENCH) }}
			>
				<AppShell>
					<PageHeader title="搜索" />
				</AppShell>
			</Routed>,
		);
	assert.doesNotMatch(shell("/"), /aria-pressed="true"/);
	assert.match(shell("/s/t1"), /aria-pressed="true"/);
	assert.match(shell("/s/t1/p/p1"), /aria-pressed="true"/);
	assert.match(shell("/candidates/p1"), /aria-pressed="true"/);
	const drawerHost = await mount(
		WORKBENCH,
		<AppShell>
			<PageHeader title="外部人才库" />
		</AppShell>,
		undefined,
		"/candidates/p1",
	);
	const drawerToggle = drawerHost.querySelector<HTMLButtonElement>(
		'button[aria-label="AI 助手"]',
	);
	assert.ok(drawerToggle);
	assert.equal(drawerToggle.getAttribute("aria-pressed"), "false");
	await act(async () => {
		drawerToggle.click();
		await import("#/routes/-components/global-right-panel");
	});
	assert.equal(drawerToggle.isConnected, false);
	const panel = drawerHost.querySelector('aside[aria-label="AI 助手"]');
	assert.ok(panel);
	assert.ok(panel.querySelector('button[aria-label="收起 AI 助手"]'));
});

test("桌面助手与画布并排，补充需求可直接填写，切换选人不会清空输入", async () => {
	const { useWorkspaceContext, usePublishSelection } = await import(
		"#/components/workspace-context"
	);
	const { useState } = await import("react");
	function Canvas() {
		const workspace = useWorkspaceContext();
		const [picked, setPicked] = useState(false);
		usePublishSelection(picked ? [{ personId: "p1", name: "合成甲" }] : []);
		return (
			<>
				<PageHeader title="搜索" />
				<button
					type="button"
					onClick={() =>
						workspace?.requestCopilot({ kind: "focus", text: "带过团队" })
					}
				>
					补充
				</button>
				<button type="button" onClick={() => setPicked(true)}>
					选人
				</button>
			</>
		);
	}
	const media = globalThis.matchMedia;
	globalThis.matchMedia = (query) =>
		media(query.includes("64rem") ? "(min-width: 1px)" : query);
	try {
		const host = await mount(
			WORKBENCH,
			<AppShell>
				<Canvas />
			</AppShell>,
			undefined,
			"/s/t1",
		);
		const click = async (label: string) => {
			const control = Array.from(host.querySelectorAll("button")).find(
				(b) => b.textContent === label,
			);
			assert.ok(control);
			await act(async () => control.click());
		};
		await click("补充");
		const panel = host.querySelector('aside[aria-label="AI 助手"]');
		assert.ok(panel);
		assert.equal(panel.getAttribute("data-placement"), "right");
		assert.equal(document.querySelector('[role="dialog"]'), null);
		assert.equal(panel.querySelector('[aria-label="历史对话"]'), null);
		assert.ok(panel.querySelector('[aria-label="新对话"]'));
		await click("选人");
		assert.match(panel.textContent ?? "", /已选 1 人/);
		assert.equal(panel.querySelector("textarea")?.value, "带过团队");
		const dismiss = panel.querySelector<HTMLButtonElement>(
			'button[aria-label="移除 已选 1 人"]',
		);
		assert.ok(dismiss, "带给助手的页面信息可以逐条划掉");
		await act(async () => dismiss.click());
		assert.doesNotMatch(panel.textContent ?? "", /已选 1 人/);
		assert.equal(panel.querySelector("textarea")?.value, "带过团队");
	} finally {
		globalThis.matchMedia = media;
	}
});

test("窄屏只挂载助手抽屉，关闭后回到画布", async () => {
	const media = globalThis.matchMedia;
	globalThis.matchMedia = (query) =>
		media(query.includes("64rem") ? "(min-width: 99999px)" : query);
	try {
		const host = await mount(
			POOL_COPILOT,
			<AppShell>
				<PageHeader title="搜索" />
			</AppShell>,
			undefined,
			"/s/t1",
		);
		const toggle = host.querySelector<HTMLButtonElement>(
			'button[aria-label="AI 助手"]',
		);
		assert.ok(toggle);
		await act(async () => toggle.click());
		assert.equal(host.querySelector('aside[aria-label="AI 助手"]'), null);
		const dialog = document.querySelector('[role="dialog"]');
		assert.ok(dialog?.querySelector('textarea[aria-label="发送给 AI 助手"]'));
		const close = dialog?.querySelector<HTMLButtonElement>(
			'button[aria-label="收起 AI 助手"]',
		);
		assert.ok(close);
		await act(async () => close.click());
		assert.equal(toggle.getAttribute("aria-pressed"), "false");
	} finally {
		globalThis.matchMedia = media;
	}
});

test("搜索页仅在未开通助手时保留独立搜索对话", async () => {
	const { getRouter } = await import("#/router");
	const Search = getRouter().routesById["/s/$turnId"].options.component;
	assert.ok(Search);
	for (const modules of [SEARCH, POOL_COPILOT, WORKBENCH]) {
		const markup = html(
			modules,
			<WorkspaceContextProvider>
				<Search />
			</WorkspaceContextProvider>,
			"/s/turn-a3",
		);
		assert.match(markup, /aria-label="搜索结果"/);
		assert.equal(markup.includes('aria-label="对话"'), !modules.copilot);
		assert.equal(markup.includes('aria-label="AI 助手"'), modules.copilot);
	}
});

const SESSION: HistoryItem = {
	kind: "session",
	sessionId: "a",
	title: "推荐算法对话",
	running: false,
	latestTurnId: null,
	ageSeconds: 60,
	at: "2026-10-01 08:00",
};
const PAGE: HistoryPage = {
	next: null,
	rows: [
		SESSION,
		{
			kind: "search",
			ageSeconds: 120,
			at: "2026-10-01 07:59",
			spec: null,
			status: "failed",
			title: "独立搜索",
			turnId: "t9",
		},
	],
	total: 2,
};

test("导航把对话和独立搜索列在同一组最近记录里，直出就有", () => {
	const markup = html(
		WORKBENCH,
		<StaticHistory page={PAGE}>
			<WorkspaceContextProvider>
				<NavContent />
			</WorkspaceContextProvider>
		</StaticHistory>,
	);
	assert.match(markup, /新对话/);
	assert.match(visibleText(markup), /最近记录.*推荐算法对话.*独立搜索/);
});

function Where() {
	const { href } = useLocation();
	return <output data-where>{href}</output>;
}

test("点开历史里的一段对话：只聊过天的在首页居中展开，搜过人的回到名单并打开助手", async () => {
	const SEARCHED: HistoryItem = {
		...SESSION,
		latestTurnId: "t7",
		sessionId: "b",
		title: "带过团队的后端",
	};
	let selected: string | null = null;
	let opened = false;
	const host = await mount(
		WORKBENCH,
		<StaticHistory page={{ ...PAGE, rows: [...PAGE.rows, SEARCHED] }}>
			<WorkspaceContextProvider
				onOpenChange={(open) => {
					opened = open;
				}}
				open={false}
				session={{
					activeSessionId: null,
					selectSession: (id) => {
						selected = id;
					},
				}}
			>
				<NavContent />
				<Where />
			</WorkspaceContextProvider>
		</StaticHistory>,
		undefined,
		"/lists",
	);
	const open = async (title: string) => {
		const item = [...host.querySelectorAll("button")].find((el) =>
			el.textContent?.includes(title),
		);
		assert.ok(item);
		await act(async () => item.click());
		return host.querySelector("[data-where]")?.textContent;
	};
	assert.equal(await open("推荐算法对话"), "/?chat=a");
	assert.equal(selected, "a");
	assert.equal(opened, false);
	assert.equal(await open("带过团队的后端"), "/s/t7");
	assert.equal(selected, "b");
	assert.equal(opened, true);
});

test("最近记录只点亮正看着的那段对话，换到别的页面不留两处高亮", () => {
	const nav = (url: string) =>
		html(
			WORKBENCH,
			<StaticHistory page={PAGE}>
				<WorkspaceContextProvider
					session={{ activeSessionId: "a", selectSession: () => {} }}
				>
					<NavContent />
				</WorkspaceContextProvider>
			</StaticHistory>,
			url,
		);
	const lit = (markup: string) =>
		[...markup.matchAll(/aria-current="page"[^>]*>(.*?)<\/(?:a|button)>/g)].map(
			(m) => visibleText(m[1] ?? ""),
		);
	assert.deepEqual(lit(nav("/lists")), ["寻访清单"]);
	assert.deepEqual(lit(nav("/")), ["新对话"]);
	assert.deepEqual(lit(nav("/?chat=a")), ["推荐算法对话"]);
});

test("助手画布保留没有选项的理解说明", async () => {
	const { THREAD } = await import(
		"../scripts/design-system/preview/samples/thread"
	);
	const { getRouter } = await import("#/router");
	const Search = getRouter().routesById["/s/$turnId"].options.component;
	const last = THREAD.at(-1);
	assert.ok(last && Search);
	const saved = last.notes;
	try {
		last.notes = { choices: null, says: "现有资料无法确认工作地点" };
		assert.match(
			html(
				WORKBENCH,
				<WorkspaceContextProvider>
					<Search />
				</WorkspaceContextProvider>,
				"/s/turn-a3",
			),
			/现有资料无法确认工作地点/,
		);
	} finally {
		last.notes = saved;
	}
});

test("桌面详情仅停靠在内容卡片，开关助手保留人员与地址", async () => {
	const { DetailDrawer } = await import("#/components/detail-drawer");
	const { WorkspaceSplit } = await import("#/components/ui/app-layout");
	const { usePublishWorkspaceContext } = await import(
		"#/components/workspace-context"
	);
	const { useLocation } = await import("@tanstack/react-router");
	function Profile() {
		usePublishWorkspaceContext(
			{ personId: "p1", personName: "合成甲" },
			"overlay",
		);
		const { pathname } = useLocation();
		return <span>{pathname}</span>;
	}
	const media = globalThis.matchMedia;
	globalThis.matchMedia = (query) =>
		media(query.includes("64rem") ? "(min-width: 1px)" : query);
	try {
		const host = await mount(
			WORKBENCH,
			<AppShell>
				<WorkspaceSplit
					detail={
						<DetailDrawer
							close={() => assert.fail("详情被意外关闭")}
							title="档案"
						>
							<Profile />
						</DetailDrawer>
					}
				>
					<PageHeader title="外部人才库" />
				</WorkspaceSplit>
			</AppShell>,
			undefined,
			"/candidates/p1",
		);
		const detail = host.querySelector(".ui-app-workspace-detail > section");
		assert.ok(detail);
		assert.equal(document.querySelector(".ui-drawer-backdrop"), null);
		const toggle = host.querySelector<HTMLButtonElement>(
			'button[aria-label="AI 助手"]',
		);
		assert.ok(toggle);
		await act(async () => toggle.click());
		const panel = host.querySelector('aside[aria-label="AI 助手"]');
		assert.ok(panel);
		assert.ok(panel.closest(".ui-app-content-card"));
		assert.equal(panel.closest(".ui-app-workspace"), null);
		assert.equal(host.querySelector('button[aria-label="AI 助手"]'), null);
		assert.match(panel.textContent ?? "", /当前查看：合成甲/);
		const close = panel.querySelector<HTMLButtonElement>(
			'button[aria-label="收起 AI 助手"]',
		);
		assert.ok(close);
		await act(async () => close.click());
		assert.ok(detail.isConnected);
		assert.match(detail.textContent ?? "", /\/candidates\/p1/);
	} finally {
		globalThis.matchMedia = media;
	}
});

test("快捷命令只给一个 AI 入口", async () => {
	const { GlobalCommandMenu } = await import(
		"#/routes/-components/global-command"
	);
	await mount(
		WORKBENCH,
		<WorkspaceContextProvider>
			<GlobalCommandMenu open onOpenChange={() => {}} />
		</WorkspaceContextProvider>,
	);
	const input = document.querySelector(".ui-command-input");
	assert.ok(input);
	await act(async () => {
		Object.getOwnPropertyDescriptor(
			HTMLInputElement.prototype,
			"value",
		)?.set?.call(input, "推荐算法");
		input.dispatchEvent(new Event("input", { bubbles: true }));
	});
	const popup = document.querySelector(".ui-command-popup");
	assert.match(popup?.textContent ?? "", /交给 AI 助手：「推荐算法」/);
	assert.doesNotMatch(popup?.textContent ?? "", /发起 AI 搜索/);
});

test("首页只有一个输入框；在首页聊天时助手在中间展开，不出现右侧侧栏", async () => {
	const media = globalThis.matchMedia;
	globalThis.matchMedia = (query) =>
		media(query.includes("64rem") ? "(min-width: 1px)" : query);
	const home = (url: string) =>
		mount(
			WORKBENCH,
			<AppShell>
				<HomeScreen
					asked={undefined}
					error={null}
					onQuery={() => true}
					understanding
				/>
				<Where />
			</AppShell>,
			undefined,
			url,
		);
	try {
		const plain = await home("/");
		await act(async () => {
			await import("#/routes/-components/global-right-panel");
		});
		assert.equal(plain.querySelector('[aria-label="AI 助手"]'), null);
		assert.equal(plain.querySelectorAll("textarea").length, 1);
		assert.equal(
			plain
				.querySelector(".ui-app-workspace")
				?.hasAttribute("data-stage-active"),
			false,
		);

		const chatting = await home("/?chat=new");
		await act(async () => {
			await import("#/routes/-components/global-right-panel");
		});
		assert.equal(chatting.querySelector('aside[aria-label="AI 助手"]'), null);
		assert.ok(
			chatting
				.querySelector(".ui-app-workspace")
				?.hasAttribute("data-stage-active"),
		);
		const stage = chatting.querySelector(
			'.ui-app-workspace-stage > section[aria-label="AI 助手"]',
		);
		assert.ok(stage, "对话投在工作区中间的舞台上");
		assert.ok(stage.querySelector('textarea[aria-label="发送给 AI 助手"]'));
		assert.equal(
			stage.querySelector('button[aria-label="收起 AI 助手"]'),
			null,
		);
		const back = stage.querySelector<HTMLButtonElement>(
			'button[aria-label="返回首页"]',
		);
		assert.ok(back);
		await act(async () => back.click());
		assert.equal(chatting.querySelector("[data-where]")?.textContent, "/");
		assert.equal(chatting.querySelector('[aria-label="AI 助手"]'), null);
	} finally {
		globalThis.matchMedia = media;
	}
});

test("助手的开场随页面变化，用语都是业务说法；页眉可以切到历史对话", async () => {
	const { CopilotWelcome } = await import(
		"#/routes/-components/copilot-welcome"
	);
	const { CopilotToolbar } = await import(
		"#/routes/-components/copilot-toolbar"
	);
	const abilities = abilitiesOf(
		{ role: "admin", poolAccess: "operate" },
		WORKBENCH,
	);
	const welcome = (context: CopilotPageContext) =>
		visibleText(
			renderToStaticMarkup(
				<CopilotWelcome
					abilities={abilities}
					context={context}
					onPick={() => {}}
				/>,
			),
		);
	const person: CopilotPageContext = {
		page: "person",
		personId: "X1",
		personName: "林候选",
	};
	const selection: CopilotPageContext = {
		page: "search",
		turnId: "t1",
		selectedPeople: [{ personId: "X1", name: "林候选" }],
	};
	const scenes: CopilotPageContext[] = [
		{ page: "other" },
		person,
		{ page: "list", listId: "l1", listName: "核心研发储备" },
		selection,
		{ page: "follow-ups" },
		{ page: "candidates" },
	];
	for (const context of scenes)
		assert.deepEqual(internalWordsIn(welcome(context)), [], context.page);
	assert.match(welcome(person), /林候选.*提炼经历亮点/);
	assert.match(welcome(selection), /已选中 1 位人选.*对比已选人选/);

	const picked: string[] = [];
	const host = await mount(
		WORKBENCH,
		<StaticHistory page={PAGE}>
			<CopilotToolbar
				hasMessages
				onClose={() => {}}
				onNew={() => {}}
				onSelect={(session) => picked.push(session.sessionId)}
				session={null}
			/>
		</StaticHistory>,
		undefined,
		"/candidates",
	);
	const history = host.querySelector<HTMLButtonElement>(
		'button[aria-label="历史对话"]',
	);
	assert.ok(history, "有历史对话时页眉给出切换入口");
	await act(async () => history.click());
	const item = [...document.querySelectorAll("button")].find((el) =>
		el.textContent?.includes("推荐算法对话"),
	);
	assert.ok(item);
	assert.doesNotMatch(document.body.textContent ?? "", /独立搜索/);
	await act(async () => item.click());
	assert.deepEqual(picked, ["a"]);
});

test("助手开场文案按模块能力裁剪，查看进行中的清单按 list:read 门控", async () => {
	const { CopilotWelcome } = await import(
		"#/routes/-components/copilot-welcome"
	);
	const renderWelcome = (
		context: CopilotPageContext,
		modules: ModuleSet,
		account?: { role: string; poolAccess: PoolAccess },
	) =>
		visibleText(
			renderToStaticMarkup(
				<CopilotWelcome
					abilities={abilitiesOf(
						account ?? { role: "admin", poolAccess: "operate" },
						modules,
					)}
					context={context}
					onPick={() => {}}
				/>,
			),
		);

	const person: CopilotPageContext = {
		page: "person",
		personId: "X1",
		personName: "林候选",
	};
	const selection: CopilotPageContext = {
		page: "search",
		turnId: "t1",
		selectedPeople: [{ personId: "X1", name: "林候选" }],
	};
	const searchWithCopilot: ModuleSet = { ...SEARCH, copilot: true };
	assert.doesNotMatch(
		renderWelcome(person, searchWithCopilot),
		/清单|联系记录/,
	);
	assert.doesNotMatch(renderWelcome(selection, searchWithCopilot), /清单/);
	assert.doesNotMatch(
		renderWelcome({ page: "search", turnId: "t1" }, searchWithCopilot),
		/清单/,
	);
	assert.doesNotMatch(
		renderWelcome({ page: "follow-ups" }, searchWithCopilot),
		/联系进展/,
	);

	// 只有 list:read（无 list:write）时仍可查看进行中的清单
	const readOnlySourcing = {
		...abilitiesOf({ role: "user", poolAccess: "none" }, SOURCING),
		"list:write": false,
	};
	const readOnlyText = visibleText(
		renderToStaticMarkup(
			<CopilotWelcome
				abilities={readOnlySourcing}
				context={{ page: "other" }}
				onPick={() => {}}
			/>,
		),
	);
	assert.match(readOnlyText, /查看进行中的清单/);
	assert.doesNotMatch(readOnlyText, /整理今日待跟进/);
});

test("清单空态文案按外部人才库读取能力裁剪", async () => {
	const { ListWorkspace } = await import(
		"#/routes/lists/$listId/-components/list-workspace"
	);
	const board = {
		list: {
			id: "00000000-0000-4000-8000-000000000010",
			name: "合成寻访清单",
			title: "合成寻访清单",
			brief: "",
			status: "active" as const,
			visibility: "private" as const,
			orgPath: null,
			root: null,
			turn: null,
			isOwner: true,
			canEditMembers: true,
			canRemoveMembers: true,
			members: 0,
		},
		table: tablePage([], 0, pageAt(0, 1)),
		externalMembers: 0,
		owners: [],
		boardLimit: 100,
		boardTruncated: false,
	};
	const sourcingText = seen(
		SOURCING,
		<WorkspaceContextProvider>
			<ListWorkspace {...board} search={{}} today={SAMPLE_TODAY} />
		</WorkspaceContextProvider>,
		`/lists/${board.list.id}`,
	);
	assert.doesNotMatch(sourcingText, /外部人才库/);
	const workbenchText = seen(
		WORKBENCH,
		<WorkspaceContextProvider>
			<ListWorkspace {...board} search={{}} today={SAMPLE_TODAY} />
		</WorkspaceContextProvider>,
		`/lists/${board.list.id}`,
	);
	assert.match(workbenchText, /外部人才库/);
});
