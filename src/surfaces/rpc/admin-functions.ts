import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { reviewJudge } from "#/capabilities/corpus/review-judge";
import {
	taskLog as runLog,
	setAutomaticDerive,
	type TaskPages,
	tasksState,
} from "#/capabilities/corpus/tasks";
import { listTerms } from "#/capabilities/corpus/terms";
import { AUDIT_VIEWS, type AuditView } from "#/kernel/audit";
import { tableQuery } from "#/kernel/paging";
import { rejudgeOf, TASK_KINDS } from "#/kernel/task";
import { auditPeople, listAudit } from "#/platform/audit/audit";
import { type JobKind, requestManualJob } from "#/platform/jobs/queue";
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
		if (!rejudge) throw new Error("没有这种重新判定的范围");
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
	.handler(({ data }) => tasksState(data));

export const setAutomaticDeriveEnabled = createServerFn({ method: "POST" })
	.middleware([requireAbility("task:manage")])
	.validator((enabled: boolean) => {
		if (typeof enabled !== "boolean")
			throw new Error("请选择开启或关闭自动解析");
		return enabled;
	})
	.handler(({ data, context }) => setAutomaticDerive(context.viewer.id, data));

/** 按需单取单次运行日志，避免状态高频轮询携带大体积日志。 */
export const taskLog = createServerFn({ method: "GET" })
	.middleware([requireAbility("task:manage")])
	.validator(z.object({ runId: z.int32().positive() }))
	.handler(({ data }) => runLog(data.runId));

export const requestTask = createServerFn({ method: "POST" })
	.middleware([requireAbility("task:manage")])
	.validator((kind: JobKind) => {
		if (kind !== "derive" && kind !== "review")
			throw new Error(`没有这种后台任务：${String(kind)}`);
		return kind;
	})
	.handler(
		async ({ data, context }): Promise<{ queued: boolean }> => ({
			queued: await requestManualJob(context.viewer.id, { kind: data }),
		}),
	);
