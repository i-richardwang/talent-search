import type { TablePage } from "./paging";

export const AUDIT_VIEWS = ["operations", "access"] as const;
export type AuditView = (typeof AUDIT_VIEWS)[number];

/** 历史事件类型：保留在约束与查询中以便追溯旧记录，不接受新写入。 */
export const RETIRED_ACCESS_ACTIONS = ["export"] as const;
export type RetiredAccessAction = (typeof RETIRED_ACCESS_ACTIONS)[number];

export const ACCESS_ACTIONS = [
	"view",
	"resume-preview",
	"resume-download",
	"derive-read",
	...RETIRED_ACCESS_ACTIONS,
] as const;

export const PEOPLE_ACTIONS = [
	...ACCESS_ACTIONS,
	"talent-add",
	"talent-link",
	"talent-remove",
] as const;

export const ACCOUNT_ACTIONS = [
	"create-account",
	"reset-password",
	"grant-admin",
	"revoke-admin",
	"disable-account",
	"enable-account",
	"set-scope",
	"create-token",
	"revoke-token",
] as const;

export type AccountAction = (typeof ACCOUNT_ACTIONS)[number];

export const TASK_ACTIONS = [
	"request-derive",
	"request-review",
	"enable-derive-schedule",
	"disable-derive-schedule",
] as const;
export type TaskAction = (typeof TASK_ACTIONS)[number];

/** 命令行批量导入候选人时用的动作：由指定账号负责，入口记成 system。 */
export const SYSTEM_IMPORT_ACTIONS = ["talent-add", "talent-link"] as const;

export const AUDIT_ACTIONS = [
	...PEOPLE_ACTIONS,
	...ACCOUNT_ACTIONS,
	...TASK_ACTIONS,
	"search",
	"workspace-op",
] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];

/** 操作经由的入口；system 是命令行：维护账号时没有操作人，导入候选人时记在负责的账号名下。 */
export const AUDIT_CHANNELS = ["ui", "copilot", "mcp", "system"] as const;
export type AuditChannel = (typeof AUDIT_CHANNELS)[number];

/** 操作经由的入口与所用令牌，随每条审计一起落库；只有外部解析服务领取经历没有入口。 */
export type AuditOrigin = { channel: AuditChannel; tokenId: string | null };
export const UI_ORIGIN: AuditOrigin = { channel: "ui", tokenId: null };
export const SYSTEM_ORIGIN: AuditOrigin = { channel: "system", tokenId: null };

/** 单份资源的查看按（账号、动作、资源、日期）只记一条，预取与刷新不重复记。 */
export const AUDIT_RESOURCES = [
	"person",
	"resume-file",
	"pending-resume",
] as const;
export type AuditResource = (typeof AUDIT_RESOURCES)[number];
export const RESOURCE_VIEW_ACTIONS = [
	"view",
	"resume-preview",
	"resume-download",
] as const;
export type ResourceViewAction = (typeof RESOURCE_VIEW_ACTIONS)[number];

export const AUDIT_LABEL: Record<AuditAction, string> = {
	search: "搜索",
	view: "查看资料",
	export: "导出名单",
	"derive-read": "领取待解析经历",
	"resume-preview": "预览简历",
	"resume-download": "下载简历",
	"talent-add": "导入候选人",
	"talent-link": "关联候选人",
	"talent-remove": "删除外部资料",
	"create-account": "新建账号",
	"reset-password": "重置密码",
	"grant-admin": "设为管理员",
	"revoke-admin": "取消管理员",
	"disable-account": "停用账号",
	"enable-account": "恢复账号",
	"set-scope": "修改权限与范围",
	"create-token": "新建访问令牌",
	"revoke-token": "撤销访问令牌",
	"workspace-op": "维护人才数据",
	"request-derive": "请求运行经历解析",
	"request-review": "请求运行词表整理",
	"enable-derive-schedule": "开启自动解析",
	"disable-derive-schedule": "关闭自动解析",
};

type AuditPerson = {
	personId: string;
	name: string | null;
	empId: string | null;
};

export type AuditRow = {
	id: number;
	at: string;
	username: string;
	name: string;
	action: AuditAction;
	people: number;
	personId: string | null;
	personName: string | null;
	text: string | null;
	accountUsername: string | null;
	accountName: string | null;
	runId: number | null;
	channel: AuditChannel | null;
	tokenPrefix: string | null;
};

/** 不是在页面上直接做的操作，标明经由哪里；页面操作与命令行维护不另标。 */
export function auditVia(row: Pick<AuditRow, "channel" | "tokenPrefix">) {
	if (row.channel === "copilot") return "经 AI 助手";
	if (row.channel === "mcp")
		return row.tokenPrefix ? `经访问令牌 ${row.tokenPrefix}` : "经访问令牌";
	return "";
}

export type AuditPeople = {
	action: AuditAction;
	people: TablePage<AuditPerson>;
};
