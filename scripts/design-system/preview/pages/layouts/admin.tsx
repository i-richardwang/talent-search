import {
	useLocation,
	useNavigate,
	useRouterState,
} from "@tanstack/react-router";
import { useState } from "react";
import { PersonRecord } from "#/components/person-drawer";
import { WorkspaceSplit } from "#/components/ui/app-layout";
import { ACCESS_ACTIONS, type AuditAction } from "#/kernel/audit";
import { pageAt, type TablePage, tablePage } from "#/kernel/paging";
import { type PersonRole, roleLine } from "#/kernel/person-status";
import { AdminPage } from "#/routes/-components/admin-page";
import { candidateSearch } from "#/routes/-lib/candidate-search";
import { AccountsPage } from "#/routes/accounts/-components/accounts-page";
import { AuditTable } from "#/routes/audit/-components/audit-table";
import { AuditPeopleDrawer } from "#/routes/audit/-components/people-drawer";
import {
	type CandidateActions,
	CandidateBoard,
} from "#/routes/candidates/-components/candidate-board";
import { PeopleTable } from "#/routes/data/-components/people-table";
import { FollowUpsBoard } from "#/routes/follow-ups/-components/follow-ups-board";
import { followUpSearch } from "#/routes/follow-ups/-search";
import { RunLogDrawer } from "#/routes/tasks/-components/run-log";
import { TaskBoard } from "#/routes/tasks/-components/task-board";
import { TermRecord } from "#/routes/terms/-components/term-drawer";
import { TermTable } from "#/routes/terms/-components/term-table";
import { Routed } from "../../routed";
import {
	ACCOUNT_ROWS,
	ASSEMBLY,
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

type Page =
	| "follow-ups"
	| "candidates"
	| "tasks"
	| "data"
	| "terms"
	| "audit"
	| "accounts";

function usePage(): Page {
	return useRouterState({
		select: (state) => {
			const path = state.location.pathname;
			if (path.startsWith("/follow-ups")) return "follow-ups";
			if (path.startsWith("/candidates")) return "candidates";
			if (path.startsWith("/data")) return "data";
			if (path.startsWith("/terms")) return "terms";
			if (path.startsWith("/audit")) return "audit";
			if (path.startsWith("/accounts")) return "accounts";
			return "tasks";
		},
	});
}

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

function pageOfRows<T>(rows: T[], want: unknown): TablePage<T> {
	const at = pageAt(rows.length, want);
	return tablePage(
		rows.slice(at.offset, at.offset + at.limit),
		rows.length,
		at,
	);
}

function Tasks() {
	const { opened } = useListView();
	const run = TASK_LANES.flatMap((l) => l.runs.rows).find(
		(r) => String(r.id) === opened,
	);
	const navigate = useNavigate();
	const running = TASK_LANES.some((lane) => lane.latest?.outcome === "running");
	return (
		<WorkspaceSplit
			detail={
				run && (
					<RunLogDrawer
						run={{ ...run, log: run.error ? [run.error] : [] }}
						close={() => void navigate({ to: "/tasks" })}
					/>
				)
			}
		>
			<AdminPage title="任务">
				<TaskBoard
					assembly={ASSEMBLY}
					busy={running}
					judge="model"
					lanes={TASK_LANES}
					onDone={() => {}}
				/>
			</AdminPage>
		</WorkspaceSplit>
	);
}

function Data() {
	const { opened, page, q } = useListView();
	const found = PEOPLE_ROWS.filter(
		(row) => row.name.includes(q) || row.personId.includes(q),
	);
	const navigate = useNavigate();
	const data = opened ? samplePerson(opened) : null;
	return (
		<WorkspaceSplit
			detail={
				data && (
					<PersonRecord
						close={() => void navigate({ search: { page, q }, to: "/data" })}
						data={data}
						key={data.person.personId}
						today={SAMPLE_TODAY}
					/>
				)
			}
		>
			<AdminPage title="人员总库">
				<PeopleTable
					list={pageOfRows(found, page)}
					q={q}
					selected={opened}
					today={SAMPLE_TODAY}
				/>
			</AdminPage>
		</WorkspaceSplit>
	);
}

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
		<WorkspaceSplit
			detail={
				detail && (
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
				)
			}
		>
			<AdminPage title="技能词典">
				<TermTable
					excluded={excluded}
					q={q}
					rejudge={() => {}}
					selected={word}
					table={pageOfRows(found, page)}
				/>
			</AdminPage>
		</WorkspaceSplit>
	);
}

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
		<WorkspaceSplit
			detail={
				selected && (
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
				)
			}
		>
			<AdminPage title="审计">
				<AuditTable
					view={access ? "access" : "operations"}
					list={pageOfRows(found, page)}
					q={q}
				/>
			</AdminPage>
		</WorkspaceSplit>
	);
}

const SAMPLE_PASSWORD = "kT7wq2NfHx9mRc4P";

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

const EXTERNAL_ROLE = {
	talentType: "外部候选人",
	curDept: "",
	curTitle: "",
	curLevel: "",
};

const SAMPLE_CANDIDATES: (PersonRole & {
	personId: string;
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

const SAMPLE_IMPORTS = [
	{
		id: "imp-1",
		filename: "林示例-2026最新版.pdf",
		status: "added",
		message: "",
		person_id: "T0101",
		visibility: "public" as const,
		org_path: null,
	},
	{
		id: "imp-2",
		filename: "陈示例-简历.pdf",
		status: "review",
		message: "请确认是否为同一人",
		person_id: null,
		visibility: "org" as const,
		org_path: "示例科技>技术中心",
	},
	{
		id: "imp-3",
		filename: "扫描件-20261128-未识别完整日期.pdf",
		status: "failed",
		message: "部分工作经历缺少起止日期，请手工核对后入库",
		person_id: null,
		visibility: "public" as const,
		org_path: null,
	},
];

const colleagues = [
	{ id: "sample-admin", name: "演示管理员" },
	{ id: "colleague-1", name: "陈思琪" },
];
function Candidates() {
	const [roster, setRoster] = useState(SAMPLE_CANDIDATES);
	const search = useLocation({
		select: (location) => candidateSearch(location.search),
		structuralSharing: true,
	});
	const tab = search.tab ?? "members";
	const { q } = search;
	const needle = q.toLowerCase();
	const mine = (m: (typeof roster)[number]) => m.ownerId === "sample-admin";
	const owners = colleagues.filter((c) =>
		roster.some((m) => m.ownerId === c.id),
	);
	const members = roster.filter((m) => {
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
		? SAMPLE_IMPORTS.filter((t) => ["review", "failed"].includes(t.status))
		: SAMPLE_IMPORTS;
	const imports = needle
		? visibleImports.filter((t) =>
				[t.filename, t.message].some((v) => v.toLowerCase().includes(needle)),
			)
		: visibleImports;
	const summary = {
		owners,
		pendingImports: SAMPLE_IMPORTS.filter((t) =>
			["review", "failed"].includes(t.status),
		).length,
		q,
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

	const actions: CandidateActions = {
		loadAssignees: async () => colleagues,
		assignOwners: async (people, toUserId) => {
			const changes = new Set(
				roster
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
		saveTouch: async () => true,
		refresh: () => {},
	};

	return (
		<CandidateBoard
			actions={actions}
			board={board}
			search={search}
			today={SAMPLE_TODAY}
		/>
	);
}

function FollowUps() {
	const search = useLocation({
		select: (location) => followUpSearch(location.search),
		structuralSharing: true,
	});
	const owned = SAMPLE_CANDIDATES.filter((m) => m.ownerId === "sample-admin");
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
				saveTouch: async () => true,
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
	if (page === "candidates") return <Candidates />;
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
							: next === "candidates"
								? { search: candidateSearch({}), to: "/candidates" }
								: { search: { page: undefined, q: "" }, to: `/${next}` },
				)
			}
			options={[
				{ label: "我的跟进", value: "follow-ups" },
				{ label: "外部人才库", value: "candidates" },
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
