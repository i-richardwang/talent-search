import {
	useLocation,
	useNavigate,
	useRouterState,
} from "@tanstack/react-router";
import { useState } from "react";
import { PersonRecord } from "#/components/person-drawer";
import { ACCESS_ACTIONS, type AuditAction } from "#/lib/audit";
import { pageAt, type TablePage, tablePage } from "#/lib/paging";
import { type PersonRole, roleLine } from "#/lib/person-status";
import { AdminPage } from "#/routes/-components/admin-page";
import { poolSearch } from "#/routes/-lib/pool-search";
import { AccountsPage } from "#/routes/accounts/-components/accounts-page";
import { AuditTable } from "#/routes/audit/-components/audit-table";
import { AuditPeopleDrawer } from "#/routes/audit/-components/people-drawer";
import { PeopleTable } from "#/routes/data/-components/people-table";
import { FollowUpsBoard } from "#/routes/follow-ups/-components/follow-ups-board";
import { followUpSearch } from "#/routes/follow-ups/-search";
import {
	type PoolActions,
	PoolBoard,
} from "#/routes/pools/-components/pool-board";
import { RunLogDrawer } from "#/routes/tasks/-components/run-log";
import { TaskBoard } from "#/routes/tasks/-components/task-board";
import { TermRecord } from "#/routes/terms/-components/term-drawer";
import { TermTable } from "#/routes/terms/-components/term-table";
import { Routed } from "../../routed";
import {
	ACCOUNT_ROWS,
	AUDIT_ROWS,
	EXCLUDED_ROWS,
	ORG_TREE,
	PEOPLE_ROWS,
	SKILL_ROWS,
	TASK_LANES,
	TERM_DETAILS,
} from "../../samples/admin";
import { SAMPLE_TODAY, samplePerson } from "../../samples/person";
import { LayoutSwitch, Shell } from "./home";

/*
 * 管理页：`src/routes/-components/admin-page.tsx` 的外壳里放我的跟进、人才池、任务、数据、
 * 词表、审计、账号七页的产品内容（`follow-ups-board.tsx`、`pool-board.tsx`、`task-board.tsx`、
 * `people-table.tsx`、`term-table.tsx`、`audit-table.tsx`、`accounts-page.tsx`）。
 * 内存路由决定当前页面，导航入口与页底切换共用同一地址。
 * 查找和翻页按地址上的 `q`、`page` 在样例上算，
 * 一页的行数由产品的 `pageAt` 给出；任务日志和审计人员明细从当前样例读取。
 * 点开 Talent 0101、「推荐系统」或「不是能力」那张表里的「周报」，右侧打开详情抽屉。
 * 账号页上新建账号、重置密码交出的是同一个样例密码，改角色、停用、
 * 恢复不改样例，表不变；当前账号是样例里的管理员 `admin`；新建时用户名填 `admin` 看用户名
 * 被占用的那一支。
 */

type Page =
	| "follow-ups"
	| "pools"
	| "tasks"
	| "data"
	| "terms"
	| "audit"
	| "accounts";

/**
 * 地址在 `/follow-ups` 下是我的跟进，`/pools` 下是人才池，`/data` 下是数据页，`/terms` 下是「标签」页，
 * `/audit` 下是审计页，`/accounts` 下是账号页，其余是任务页。
 */
function usePage(): Page {
	return useRouterState({
		select: (state) => {
			const path = state.location.pathname;
			if (path.startsWith("/follow-ups")) return "follow-ups";
			if (path.startsWith("/pools")) return "pools";
			if (path.startsWith("/data")) return "data";
			if (path.startsWith("/terms")) return "terms";
			if (path.startsWith("/audit")) return "audit";
			if (path.startsWith("/accounts")) return "accounts";
			return "tasks";
		},
	});
}

/** 地址上的词、页码和看的是不是「不是能力」那张表，以及路径最后一段（开着详情的那个工号或词）。 */
function useListView() {
	const { search, pathname } = useRouterState({
		select: (state) => state.location,
	});
	const {
		q = "",
		page,
		excluded = false,
	} = search as { q?: string; page?: number; excluded?: boolean };
	return {
		excluded,
		opened: /^\/[^/]+\/([^/]+)$/.exec(pathname)?.[1],
		page,
		q,
	};
}

/** 服务端那一套算术用在样例上：按地址上的页码取一页。 */
function pageOfRows<T>(rows: T[], want: unknown): TablePage<T> {
	const at = pageAt(rows.length, want);
	return tablePage(
		rows.slice(at.offset, at.offset + at.limit),
		rows.length,
		at,
	);
}

/** 任务页：每类任务一张卡，解析正在跑，所以「立即运行」都是禁用的。 */
function Tasks() {
	const { opened } = useListView();
	const run = TASK_LANES.flatMap((l) => l.runs.rows).find(
		(r) => String(r.id) === opened,
	);
	const navigate = useNavigate();
	const running = TASK_LANES.some((lane) => lane.latest?.outcome === "running");
	return (
		<AdminPage title="任务">
			<TaskBoard
				busy={running}
				judge="model"
				lanes={TASK_LANES}
				onDone={() => {}}
			/>
			{run && (
				<RunLogDrawer
					run={{ ...run, log: run.error ? [run.error] : [] }}
					close={() => void navigate({ to: "/tasks" })}
				/>
			)}
		</AdminPage>
	);
}

/** 人员总库页：按姓名或工号找人。 */
function Data() {
	const { opened, page, q } = useListView();
	const found = PEOPLE_ROWS.filter(
		(row) => row.name.includes(q) || row.personId.includes(q),
	);
	const navigate = useNavigate();
	const data = opened ? samplePerson(opened) : null;
	return (
		<AdminPage title="人员总库">
			<PeopleTable
				list={pageOfRows(found, page)}
				q={q}
				selected={opened}
				today={SAMPLE_TODAY}
			/>
			{data && (
				<PersonRecord
					close={() => void navigate({ search: { page, q }, to: "/data" })}
					data={data}
					key={data.person.personId}
					today={SAMPLE_TODAY}
				/>
			)}
		</AdminPage>
	);
}

/** 技能词典页：词、其他写法或所属的词里有这个词就算匹配。 */
function Terms() {
	const { excluded, opened, page, q } = useListView();
	const found = (excluded ? EXCLUDED_ROWS : SKILL_ROWS).filter((row) =>
		[row.canonical, ...row.aliases, row.parent ?? ""].some((word) =>
			word.includes(q),
		),
	);
	const navigate = useNavigate();
	const word = opened && decodeURIComponent(opened);
	const detail = TERM_DETAILS.find((term) => term.canonical === word);
	return (
		<AdminPage title="技能词典">
			<TermTable
				excluded={excluded}
				q={q}
				rejudge={() => {}}
				selected={word}
				table={pageOfRows(found, page)}
			/>
			{detail && (
				<TermRecord
					close={() =>
						void navigate({
							search: { excluded: excluded || undefined, page, q },
							to: "/terms",
						})
					}
					key={detail.canonical}
					rejudge={() => {}}
					term={detail}
				/>
			)}
		</AdminPage>
	);
}

/** 审计页：账号、人或搜索内容里有这个词就算匹配。 */
function Audit() {
	const navigate = useNavigate();
	const { opened, page, q } = useListView();
	const access = useLocation({ select: (l) => l.search.view === "access" });
	const selected = AUDIT_ROWS.find((r) => String(r.id) === opened);
	const membersPage = useLocation({ select: (l) => l.search.members });
	const accessActions: readonly AuditAction[] = ACCESS_ACTIONS;
	const found = AUDIT_ROWS.filter((row) =>
		access ? accessActions.includes(row.action) : row.action !== "derive-read",
	).filter((row) =>
		[
			row.username,
			row.name,
			row.personId,
			row.personName,
			...row.members.flatMap((p) => [p.name, p.empId, p.personId]),
			row.text,
			row.accountUsername,
			row.accountName,
		].some((value) => value?.includes(q)),
	);
	return (
		<AdminPage title="审计">
			<AuditTable
				view={access ? "access" : "operations"}
				list={pageOfRows(found, page)}
				q={q}
			/>
			{selected && (
				<AuditPeopleDrawer
					eventId={String(selected.id)}
					search={{ page, q, view: access ? "access" : undefined }}
					event={{
						action: selected.action,
						people: pageOfRows(selected.members, membersPage),
					}}
					close={() =>
						void navigate({
							to: "/audit",
							search: { page, q, view: access ? "access" : undefined },
						})
					}
				/>
			)}
		</AdminPage>
	);
}

/** 账号页样例里交出的密码。 */
const SAMPLE_PASSWORD = "kT7wq2NfHx9mRc4P";

/** 账号页：用户名或显示名称里有这个词就算匹配。 */
function Accounts() {
	const { page, q } = useListView();
	const found = ACCOUNT_ROWS.filter(
		(row) => row.username.includes(q) || row.name.includes(q),
	);
	return (
		<AccountsPage
			actions={{
				create: async (username) =>
					ACCOUNT_ROWS.some((row) => row.username === username)
						? null
						: SAMPLE_PASSWORD,
				reset: async () => SAMPLE_PASSWORD,
				setPermissions: async () => {},
				orgs: async () => ORG_TREE,
				setAdmin: async () => {},
				setDisabled: async () => {},
			}}
			list={pageOfRows(found, page)}
			q={q}
			self="admin"
		/>
	);
}

const SAMPLE_POOLS = [
	{
		id: "external",
		name: "外部人才池",
		org_path: null,
	},
	{
		id: "tech-reserve",
		name: "技术中心储备池",
		org_path: "示例科技>技术中心>搜索与推荐基础设施研发部",
	},
];

/** 外部候选人没有现任的部门、岗位、职级。 */
const EXTERNAL_ROLE = {
	talentType: "外部候选人",
	curDept: "",
	curTitle: "",
	curLevel: "",
};

/** 池里的人：三位外部候选人，一位入池后已经入职的员工。 */
const SAMPLE_POOL_MEMBERS: (PersonRole & {
	personId: string;
	poolId: string;
	name: string;
	ownerId: string | null;
	ownerName: string;
	ownerProtected: boolean;
	lastTouchedAt: string | null;
	touchIntent: string;
	nextFollowUpAt: string | null;
	latestNotes: string;
})[] = [
	{
		personId: "T0101",
		poolId: "external",
		name: "林示例",
		...EXTERNAL_ROLE,
		recentCompany: "示例云科技",
		recentTitle: "资深推荐算法工程师",
		ownerId: null,
		ownerName: "",
		ownerProtected: false,
		lastTouchedAt: "2026-11-18",
		touchIntent: "开放可聊",
		nextFollowUpAt: "2026-12-20",
		latestNotes: "目前稳定，年底拿完年终奖后可进一步聊。",
	},
	{
		personId: "T0102",
		poolId: "external",
		name: "周示例",
		...EXTERNAL_ROLE,
		recentCompany: "示例出行",
		recentTitle: "架构师",
		ownerId: "sample-admin",
		ownerName: "演示管理员",
		ownerProtected: true,
		lastTouchedAt: "2026-11-26",
		touchIntent: "积极看机会",
		nextFollowUpAt: "2026-12-03",
		latestNotes: "对平台工程方向兴趣高，已约下周初聊。",
	},
	{
		personId: "T0103",
		poolId: "tech-reserve",
		name: "陆示例",
		...EXTERNAL_ROLE,
		recentCompany: "示例智能",
		recentTitle: "大模型算法专家",
		ownerId: "colleague-1",
		ownerName: "陈思琪",
		ownerProtected: true,
		lastTouchedAt: "2026-11-24",
		touchIntent: "流程中",
		nextFollowUpAt: "2026-12-05",
		latestNotes: "已约二面，重点考察推理加速落地。",
	},
	{
		personId: "T0104",
		poolId: "tech-reserve",
		name: "Talent 0104",
		talentType: "在职员工",
		curDept: "内容理解部",
		curTitle: "算法工程师",
		curLevel: "L6",
		recentCompany: "示例视频",
		recentTitle: "推荐算法工程师",
		ownerId: null,
		ownerName: "",
		ownerProtected: false,
		lastTouchedAt: null,
		touchIntent: "",
		nextFollowUpAt: null,
		latestNotes: "",
	},
];

const SAMPLE_POOL_IMPORTS = [
	{
		id: "imp-1",
		filename: "林示例-2026最新版.pdf",
		status: "added",
		message: "",
		person_id: "T0101",
		pool_id: "external",
	},
	{
		id: "imp-2",
		filename: "陈示例-简历.pdf",
		status: "review",
		message: "请确认是否为同一人",
		person_id: null,
		pool_id: "tech-reserve",
	},
	{
		id: "imp-3",
		filename: "扫描件-20261128-未识别完整日期.pdf",
		status: "failed",
		message: "部分工作经历缺少起止日期，请手工核对后入池",
		person_id: null,
		pool_id: "external",
	},
];

const colleagues = [
	{ id: "sample-admin", name: "演示管理员" },
	{ id: "colleague-1", name: "陈思琪" },
];
function Pools() {
	const [roster, setRoster] = useState(SAMPLE_POOL_MEMBERS);
	const search = useLocation({
		select: (location) => poolSearch(location.search),
		structuralSharing: true,
	});
	const tab = search.tab ?? "members";
	const selected =
		tab === "imports"
			? null
			: (SAMPLE_POOLS.find((p) => p.id === search.poolId)?.id ?? null);
	const { q } = search;
	const needle = q.toLowerCase();
	const mine = (m: (typeof roster)[number]) => m.ownerId === "sample-admin";
	const inPool = roster.filter(
		(m) => selected === null || m.poolId === selected,
	);
	const owners = colleagues.filter((c) =>
		inPool.some((m) => m.ownerId === c.id),
	);
	const members = inPool.filter((m) => {
		if (search.owner === "mine" && !mine(m)) return false;
		if (search.owner === "unassigned" && m.ownerId !== null) return false;
		if (
			search.owner &&
			!["mine", "unassigned"].includes(search.owner) &&
			m.ownerId !== search.owner
		)
			return false;
		if (search.intent && m.touchIntent !== search.intent) return false;
		const follow = m.nextFollowUpAt;
		if (search.follow === "due" && !(follow && follow <= SAMPLE_TODAY))
			return false;
		if (
			search.follow === "week" &&
			!(follow && follow >= SAMPLE_TODAY && follow <= "2026-12-10")
		)
			return false;
		if (
			search.follow === "unset" &&
			!(m.talentType === "外部候选人" && follow === null)
		)
			return false;
		if (!needle) return true;
		return [
			m.name,
			roleLine(m),
			m.ownerName,
			m.touchIntent,
			m.latestNotes,
		].some((v) => v.toLowerCase().includes(needle));
	});
	const visibleImports = search.pendingOnly
		? SAMPLE_POOL_IMPORTS.filter((t) => ["review", "failed"].includes(t.status))
		: SAMPLE_POOL_IMPORTS;
	const imports = needle
		? visibleImports.filter((t) =>
				[t.filename, t.message].some((v) => v.toLowerCase().includes(needle)),
			)
		: visibleImports;
	const summary = {
		owners,
		pendingImports: SAMPLE_POOL_IMPORTS.filter((t) =>
			["review", "failed"].includes(t.status),
		).length,
		pools: SAMPLE_POOLS,
		q,
		selected,
	};
	const board =
		tab === "imports"
			? {
					...summary,
					list: {
						tab: "imports" as const,
						hasActiveImports: false,
						table: pageOfRows(imports, search.page),
					},
				}
			: {
					...summary,
					list: {
						tab: "members" as const,
						table: pageOfRows(members, search.page),
					},
				};

	const actions: PoolActions = {
		loadAssignees: async () => colleagues,
		assignOwners: async (people, toUserId) => {
			const changes = new Set(
				inPool
					.filter((m) => people.includes(m.personId) && m.ownerId !== toUserId)
					.map((m) => m.personId),
			);
			const name = colleagues.find((c) => c.id === toUserId)?.name ?? "";
			setRoster((rows) =>
				rows.map((m) =>
					changes.has(m.personId)
						? {
								...m,
								ownerId: toUserId,
								ownerName: name,
								ownerProtected: toUserId !== null,
							}
						: m,
				),
			);
			return {
				updated: changes.size,
				skipped: people.length - changes.size,
			};
		},
		decide: async () => {},
		upload: async () => {},
		draftTouch: async (_person, text, today) => ({
			touched: today,
			notes: text,
		}),
		recordTouch: async () => {},
		savePool: async () => {},
		orgs: async () => ORG_TREE,
		refresh: () => {},
	};

	return (
		<PoolBoard
			actions={actions}
			board={board}
			today={SAMPLE_TODAY}
			target={search}
		/>
	);
}

/** 我的跟进：样例里演示管理员负责的候选人，约定今天回访的那一位在「待跟进」。 */
function FollowUps() {
	const search = useLocation({
		select: (location) => followUpSearch(location.search),
		structuralSharing: true,
	});
	const owned = SAMPLE_POOL_MEMBERS.filter((m) => m.ownerId === "sample-admin");
	const isDue = (m: (typeof owned)[number]) =>
		m.nextFollowUpAt !== null && m.nextFollowUpAt <= SAMPLE_TODAY;
	const needle = (search.q ?? "").toLowerCase();
	const rows = (search.view === "owned" ? owned : owned.filter(isDue))
		.filter((m) => !search.intent || m.touchIntent === search.intent)
		.filter(
			(m) =>
				!needle ||
				[m.name, roleLine(m), m.latestNotes].some((v) =>
					v.toLowerCase().includes(needle),
				),
		)
		.map((m) => ({
			personId: m.personId,
			name: m.name,
			ownerId: m.ownerId,
			ownerName: m.ownerName,
			ownerProtected: m.ownerProtected,
			talentType: m.talentType,
			curDept: m.curDept,
			curTitle: m.curTitle,
			curLevel: m.curLevel,
			recentCompany: m.recentCompany,
			recentTitle: m.recentTitle,
			touchIntent: m.touchIntent,
			lastTouchedAt: m.lastTouchedAt,
			nextFollowUpAt: m.nextFollowUpAt,
			latestNotes: m.latestNotes,
			lists:
				m.personId === "T0102"
					? [
							{
								id: "sample-list",
								name: "平台技术负责人",
								stage: "跟进中" as const,
							},
						]
					: [],
		}));
	return (
		<FollowUpsBoard
			actions={{
				draftTouch: async (_person, text, today) => ({
					touched: today,
					notes: text,
				}),
				recordTouch: async () => {},
				refresh: () => {},
			}}
			board={{
				owns: owned.length > 0,
				table: pageOfRows(rows, search.page),
			}}
			search={search}
			today={SAMPLE_TODAY}
		/>
	);
}

function Admin() {
	const page = usePage();
	if (page === "follow-ups") return <FollowUps />;
	if (page === "pools") return <Pools />;
	if (page === "data") return <Data />;
	if (page === "terms") return <Terms />;
	if (page === "audit") return <Audit />;
	if (page === "accounts") return <Accounts />;
	return <Tasks />;
}

function PageSwitch() {
	const navigate = useNavigate();
	return (
		<LayoutSwitch<Page>
			label="管理页"
			onChange={(next) =>
				void navigate(
					next === "tasks"
						? { to: "/tasks" }
						: next === "follow-ups"
							? { to: "/follow-ups" }
							: next === "pools"
								? {
										search: {
											page: undefined,
											poolId: undefined,
											q: "",
											tab: undefined,
										},
										to: "/pools",
									}
								: { search: { page: undefined, q: "" }, to: `/${next}` },
				)
			}
			options={[
				{ label: "我的跟进", value: "follow-ups" },
				{ label: "人才池", value: "pools" },
				{ label: "任务", value: "tasks" },
				{ label: "人员总库", value: "data" },
				{ label: "技能词典", value: "terms" },
				{ label: "审计", value: "audit" },
				{ label: "账号", value: "accounts" },
			]}
			value={usePage()}
		/>
	);
}

export function AdminLayoutPage() {
	return (
		<Routed url="/tasks">
			<Shell>
				<Admin />
			</Shell>
			<PageSwitch />
		</Routed>
	);
}
