import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import {
	createUser,
	listAccounts,
	organizations,
	resetUserPassword,
	setUserDisabled,
	setUserRole,
	setUserScope,
} from "#/capabilities/admin/accounts";
import { auditPeople, listAudit } from "#/capabilities/admin/audit-log";
import {
	type JobKind,
	requestManualJob,
} from "#/capabilities/admin/task-requests";
import { reviewJudge } from "#/capabilities/corpus/review-judge";
import {
	taskLog as runLog,
	setAutomaticDerive,
	tasksState,
} from "#/capabilities/corpus/tasks";
import { listTerms } from "#/capabilities/corpus/terms";
import { AUDIT_VIEWS, type AuditView } from "#/kernel/audit";
import { poolAccessOf } from "#/kernel/auth";
import { DomainError } from "#/kernel/errors";
import { tableQuery } from "#/kernel/paging";
import { rejudgeOf, TASK_KINDS, type TaskPages } from "#/kernel/task";
import { requireAbility } from "./auth-functions";

export const auditList = createServerFn({ method: "GET" })
	.middleware([requireAbility("audit:read")])
	.validator((d: { q: unknown; page: unknown; view?: AuditView }) => ({
		...tableQuery(d),
		view: z.enum(AUDIT_VIEWS).default("operations").parse(d.view),
	}))
	.handler(({ data }) => listAudit(data.q, data.page, data.view));

export const auditEventPeople = createServerFn({ method: "GET" })
	.middleware([requireAbility("audit:read")])
	.validator(
		z.object({
			id: z.int32().positive(),
			page: z.number().optional(),
		}),
	)
	.handler(({ data }) => auditPeople(data.id, data.page));

export const excludedTable = createServerFn({ method: "GET" })
	.middleware([requireAbility("term:review")])
	.validator(tableQuery)
	.handler(({ data, context }) =>
		listTerms({ account: context.viewer.id }, data.q, data.page, true),
	);

export const rejudgeTerms = createServerFn({ method: "POST" })
	.middleware([requireAbility("term:review")])
	.validator((raw: unknown) => {
		const rejudge = rejudgeOf(raw);
		if (!rejudge) throw new DomainError("没有这种重新判定的范围");
		return rejudge;
	})
	.handler(async ({ data, context }): Promise<"queued" | "busy" | "off"> => {
		if (reviewJudge() === "off") return "off";
		return (await requestManualJob(context.viewer.id, {
			kind: "review",
			rejudge: data,
		}))
			? "queued"
			: "busy";
	});

export const tasksStatus = createServerFn({ method: "GET" })
	.middleware([requireAbility("task:manage")])
	.validator(
		(pages: TaskPages): TaskPages =>
			Object.fromEntries(
				TASK_KINDS.map((kind) => [kind, Number(pages?.[kind]) || 1]),
			),
	)
	.handler(({ data, context }) =>
		tasksState(data, { account: context.viewer.id }),
	);

export const setAutomaticDeriveEnabled = createServerFn({ method: "POST" })
	.middleware([requireAbility("task:manage")])
	.validator((enabled: boolean) => {
		if (typeof enabled !== "boolean")
			throw new DomainError("请选择开启或关闭自动解析");
		return enabled;
	})
	.handler(({ data, context }) => setAutomaticDerive(context.viewer.id, data));

/** 按需单取单次运行日志，避免状态高频轮询携带大体积日志。 */
export const taskLog = createServerFn({ method: "GET" })
	.middleware([requireAbility("task:manage")])
	.validator(z.object({ runId: z.int32().positive() }))
	.handler(({ data, context }) =>
		runLog(data.runId, { account: context.viewer.id }),
	);

export const requestTask = createServerFn({ method: "POST" })
	.middleware([requireAbility("task:manage")])
	.validator((kind: JobKind) => {
		if (kind !== "derive" && kind !== "review")
			throw new DomainError(`没有这种后台任务：${String(kind)}`);
		return kind;
	})
	.handler(
		async ({ data, context }): Promise<{ queued: boolean }> => ({
			queued: await requestManualJob(context.viewer.id, { kind: data }),
		}),
	);

export const accountTable = createServerFn({ method: "GET" })
	.middleware([requireAbility("account:manage")])
	.validator(tableQuery)
	.handler(({ data }) => listAccounts(data.q, data.page));

const username = (d: { username: unknown }) => String(d.username ?? "");

const ORGS_MAX = 50;

function orgsIn(raw: unknown): string[] {
	if (
		!Array.isArray(raw) ||
		!raw.every((org): org is string => typeof org === "string")
	)
		throw new DomainError("数据范围应是几条部门路径");
	if (raw.length > ORGS_MAX)
		throw new DomainError(`数据范围最多 ${ORGS_MAX} 个组织`);
	return raw;
}

export const createAccount = createServerFn({ method: "POST" })
	.middleware([requireAbility("account:manage")])
	.validator(
		(d: {
			username: unknown;
			name: unknown;
			admin: unknown;
			poolAccess: unknown;
			orgs: unknown;
		}) => ({
			username: username(d),
			name: String(d.name ?? ""),
			admin: d.admin === true,
			poolAccess: poolAccessOf(d.poolAccess),
			orgs: orgsIn(d.orgs),
		}),
	)
	.handler(({ data, context }) =>
		createUser(
			context.viewer.id,
			data.username,
			data.name,
			data.admin,
			data.orgs,
			data.poolAccess,
		),
	);

export const setAccountScope = createServerFn({ method: "POST" })
	.middleware([requireAbility("account:manage")])
	.validator(
		(d: { username: unknown; orgs: unknown; poolAccess: unknown }) => ({
			username: username(d),
			poolAccess: poolAccessOf(d.poolAccess),
			orgs: orgsIn(d.orgs),
		}),
	)
	.handler(({ data, context }) =>
		setUserScope(context.viewer.id, data.username, data.orgs, data.poolAccess),
	);

export const organizationTree = createServerFn({ method: "GET" })
	.middleware([requireAbility("account:manage")])
	.handler(() => organizations());

export const resetPassword = createServerFn({ method: "POST" })
	.middleware([requireAbility("account:manage")])
	.validator((d: { username: unknown }) => ({ username: username(d) }))
	.handler(({ data, context }) =>
		resetUserPassword(context.viewer.id, data.username),
	);

export const setAccountRole = createServerFn({ method: "POST" })
	.middleware([requireAbility("account:manage")])
	.validator((d: { username: unknown; admin: unknown }) => ({
		username: username(d),
		admin: d.admin === true,
	}))
	.handler(({ data, context }) =>
		setUserRole(context.viewer.id, data.username, data.admin),
	);

export const setAccountDisabled = createServerFn({ method: "POST" })
	.middleware([requireAbility("account:manage")])
	.validator((d: { username: unknown; disabled: unknown }) => ({
		username: username(d),
		disabled: d.disabled === true,
	}))
	.handler(({ data, context }) =>
		setUserDisabled(context.viewer.id, data.username, data.disabled),
	);
