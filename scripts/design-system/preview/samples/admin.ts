import type { AccountRow } from "#/capabilities/admin/accounts";
import type { Assembly } from "#/capabilities/admin/assembly";
import type { DeriveProgress } from "#/capabilities/corpus/derive";
import type { TaskLane, TaskRunView } from "#/capabilities/corpus/tasks";
import type { TermDetail, TermEntry } from "#/capabilities/corpus/terms";
import type { PersonRow } from "#/capabilities/people/data";
import { type OrgNode, orgTree } from "#/kernel/org";
import { PAGE_SIZE, pageAt, RUNS_PAGE, tablePage } from "#/kernel/paging";
import type { AuditRow } from "#/platform/audit/audit";
import { EXPERIENCES, PEOPLE } from "./people";

const NOW = Date.parse("2026-09-26T09:00:00");

function run(
	id: number,
	kind: TaskRunView["kind"],
	startedAt: string,
	seconds: number | null,
	outcome: TaskRunView["outcome"],
	error: string | null = null,
): TaskRunView {
	return {
		id,
		kind,
		trigger: kind === "sync" ? "cli" : "schedule",
		requestedBy: null,
		processed: kind === "derive" ? 2 : null,
		source: kind === "sync" ? "csv-dir" : "",
		startedAt: `2026-${startedAt}`,
		ageSeconds: Math.round(
			(NOW - Date.parse(`2026-${startedAt.replace(" ", "T")}:00`)) / 1000,
		),
		seconds,
		error,
		outcome,
	};
}

function lane(
	kind: TaskLane["kind"],
	rows: TaskRunView[],
	progress?: DeriveProgress,
): TaskLane {
	const at = pageAt(rows.length, 1, RUNS_PAGE);
	return {
		kind,
		latest: rows[0] ?? null,
		runs: tablePage(rows.slice(0, at.limit), rows.length, at),
		...(progress && { derivation: { progress, automatic: true } }),
	};
}

const dailySync = (days: number) =>
	run(
		31 - days * 3,
		"sync",
		`09-${String(26 - days).padStart(2, "0")} 08:00`,
		38 + ((days * 7) % 9),
		"done",
	);

export const ASSEMBLY: Assembly = {
	edition: "workbench",
	editionLabel: "寻访工作台",
	instanceName: null,
	modules: [
		{ id: "sourcing", label: "寻访协作", enabled: true },
		{ id: "pool", label: "外部人才库与跟进", enabled: true },
		{ id: "copilot", label: "站内 AI 助手", enabled: true },
		{ id: "mcp", label: "个人工作台 MCP", enabled: false },
	],
	queues: ["经历解析", "技能词典整理", "简历导入"],
	capabilities: [
		{ label: "AI 搜索", status: "已开通", ready: true },
		{ label: "经历解析", status: "AI 抽取能力并对齐岗位序列", ready: true },
		{ label: "技能词典整理", status: "AI 整理", ready: true },
		{ label: "简历解析", status: "未开通", ready: false },
		{ label: "AI 助手", status: "已开通", ready: true },
	],
};

export const TASK_LANES: TaskLane[] = [
	lane("sync", [
		run(31, "sync", "09-26 08:00", 42, "done"),
		run(28, "sync", "09-25 08:00", 39, "done"),
		run(24, "sync", "09-24 08:00", null, "interrupted"),
		...[3, 4, 5, 6, 7, 8].map(dailySync),
	]),
	lane(
		"derive",
		[
			run(32, "derive", "09-26 08:01", null, "running"),
			run(29, "derive", "09-25 08:01", 611, "done"),
		],
		{
			done: EXPERIENCES.length - 2,
			extractDone: EXPERIENCES.length - 2,
			alignDone: EXPERIENCES.length - 1,
			total: EXPERIENCES.length,
		},
	),
	lane("review", [
		run(
			30,
			"review",
			"09-25 20:00",
			87,
			"failed",
			"AI 服务连续 3 次没有作答：POST /v1/chat/completions 超时（60s），重试 3 次后放弃；已经判完的词下一轮生效。",
		),
		run(26, "review", "09-24 20:00", 132, "done"),
	]),
];

const ROSTER_JOBS: [dept: string, title: string, seq: [string, string]][] = [
	["推荐算法部", "算法工程师", ["技术", "算法"]],
	["数据平台部", "数据开发工程师", ["技术", "数据"]],
	["用户增长部", "产品经理", ["产品", "产品经理"]],
	["基础架构部", "后端开发工程师", ["技术", "研发"]],
	["商业化部", "销售经理", ["销售", "直销"]],
];

export const PEOPLE_ROWS: PersonRow[] = [
	...PEOPLE.map((e) => ({
		curDept: e.curDept,
		curLevel: e.curLevel,
		curSeqL1: e.curSeqL1,
		curSeqL2: e.curSeqL2,
		empId: e.empId,
		talentType: e.talentType,
		recentCompany: e.recentCompany,
		touchIntent: e.touchIntent,
		nextFollowUpAt: e.nextFollowUpAt,
		recentTitle: e.recentTitle,
		curTitle: e.curTitle,
		personId: e.personId,
		name: e.name,
	})),
	...Array.from({ length: PAGE_SIZE + 10 - PEOPLE.length }, (_, i) => {
		const no = String(107 + i).padStart(4, "0");
		const [curDept, curTitle, [curSeqL1, curSeqL2]] = ROSTER_JOBS[
			i % ROSTER_JOBS.length
		] ?? ["", "", ["", ""]];
		return {
			curDept,
			curLevel: `T${6 + (i % 3)}`,
			curSeqL1,
			curSeqL2,
			curTitle,
			recentCompany: "",
			touchIntent: "",
			nextFollowUpAt: null,
			recentTitle: "",
			personId: `T${no}`,
			empId: `T${no}`,
			talentType: "在职员工",
			name: `Talent ${no}`,
		};
	}),
];

export const SKILL_ROWS: TermEntry[] = [
	{
		canonical: "机器学习",
		parent: null,
		aliases: ["ML"],
		people: 9,
		pending: false,
	},
	{
		canonical: "推荐系统",
		parent: "机器学习",
		aliases: ["推荐算法", "个性化推荐"],
		people: 5,
		pending: false,
	},
	{
		canonical: "推荐排序",
		parent: "推荐系统",
		aliases: ["精排"],
		people: 3,
		pending: false,
	},
	{
		canonical: "数据分析",
		parent: null,
		aliases: ["数据挖掘"],
		people: 3,
		pending: false,
	},
	{
		canonical: "召回",
		parent: "推荐系统",
		aliases: [],
		people: 2,
		pending: false,
	},
	{
		canonical: "实时特征",
		parent: null,
		aliases: ["实时特征工程"],
		people: 2,
		pending: false,
	},
	{
		canonical: "广告算法",
		parent: "机器学习",
		aliases: ["计算广告"],
		people: 1,
		pending: true,
	},
];

export const EXCLUDED_ROWS: TermEntry[] = ["周报", "策略会", "沟通协调"].map(
	(canonical, index) => ({
		aliases: [],
		canonical,
		children: 0,
		parent: null,
		people: 3 - index,
		pending: false,
	}),
);

export const SKILL_DETAIL: TermDetail = detailOf(SKILL_ROWS, "推荐系统");

export const TERM_DETAILS: TermDetail[] = [
	SKILL_DETAIL,
	{ ...detailOf(EXCLUDED_ROWS, "周报"), excluded: true },
];

function detailOf(rows: TermEntry[], canonical: string): TermDetail {
	const row = rows.find((entry) => entry.canonical === canonical);
	if (!row) throw new Error(`词表里没有 ${canonical}`);
	const parent = rows.find((entry) => entry.canonical === row.parent);
	return {
		aliases: row.aliases,
		canonical,
		children: rows
			.filter((entry) => entry.parent === canonical)
			.map((entry) => ({ canonical: entry.canonical, people: entry.people })),
		parent: parent
			? { canonical: parent.canonical, people: parent.people }
			: null,
		excluded: false,
		people: row.people,
		pending: row.pending,
	};
}

function audited(
	id: number,
	minute: number,
	account: Pick<AuditRow, "name" | "username">,
	did:
		| { action: "search"; text: string }
		| { action: "view" | "export" | "derive-read"; members: number[] }
		| {
				action: "create-account" | "disable-account";
				target: Pick<AccountRow, "name" | "username">;
		  },
): AuditRow & { members: typeof PEOPLE } {
	const members =
		"members" in did ? did.members.flatMap((i) => PEOPLE.slice(i, i + 1)) : [];
	const person = members.length === 1 ? members[0] : undefined;
	const target = "target" in did ? did.target : undefined;
	return {
		...account,
		members,
		people: members.length,
		runId: null,
		accountName: target?.name ?? null,
		accountUsername: target?.username ?? null,
		action: did.action,
		at: `2026-09-26 08:${String(minute).padStart(2, "0")}:10`,
		personId: person?.personId ?? null,
		personName: person?.name ?? null,
		id,
		text: "text" in did ? did.text : null,
	};
}

const HR = { name: "招聘同事", username: "hr_user" };
const ADMIN = { name: "管理员", username: "admin" };
const LEFT = { name: "离职同事", username: "former_user" };

export const ORG_TREE: OrgNode[] = orgTree([
	"示例科技>技术中心>平台技术部",
	"示例科技>技术中心>推荐算法部",
	"示例科技>技术中心>搜索与推荐基础设施研发部",
	"示例科技>技术中心>推荐平台部",
	"示例科技>增长中心>用户增长部",
	"示例科技>增长中心>渠道运营部",
	"示例科技>出行事业部>运营部",
	"示例科技>出行事业部>产品部",
	"示例科技>数据智能部>商业分析组",
	"示例科技>安全与风控部>合规审核组",
	"示例科技>供应链事业部>调度研发部",
	"示例科技>创新业务部>前沿实验室",
	"示例科技>战略合作部>生态合作组",
	"示例科技>法务与合规部>知识产权组",
	"示例科技>财务管理部>预算分析组",
	"示例科技>公共事务部>区域发展组",
	"示例科技>职能中心>人力资源部",
]);

export const ACCOUNT_ROWS: AccountRow[] = [
	{
		...ADMIN,
		poolAccess: "operate",
		admin: true,
		disabled: false,
		orgs: ["示例科技"],
		people: 4210,
	},
	{
		...LEFT,
		poolAccess: "none",
		admin: false,
		disabled: true,
		orgs: ["示例科技>增长中心"],
		people: 318,
	},
	{
		...HR,
		poolAccess: "operate",
		admin: false,
		disabled: false,
		orgs: ["示例科技>技术中心", "示例科技>增长中心>用户增长部"],
		people: 1467,
	},
];

export const AUDIT_ROWS = [
	audited(
		7,
		54,
		{ name: "外部解析服务", username: "" },
		{ action: "derive-read", members: [1, 2] },
	),
	audited(6, 52, HR, { action: "export", members: [0, 1, 2] }),
	audited(5, 47, HR, { action: "view", members: [1] }),
	audited(4, 45, HR, { action: "view", members: [0] }),
	audited(3, 41, HR, {
		action: "search",
		text: "做过推荐系统、带过团队的后端",
	}),
	audited(2, 12, ADMIN, { action: "disable-account", target: LEFT }),
	audited(1, 10, ADMIN, { action: "create-account", target: HR }),
];
