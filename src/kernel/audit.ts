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

export const AUDIT_ACTIONS = [
	...PEOPLE_ACTIONS,
	...ACCOUNT_ACTIONS,
	...TASK_ACTIONS,
	"search",
	"workspace-op",
] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];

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
};

export type AuditPeople = {
	action: AuditAction;
	people: TablePage<AuditPerson>;
};
