import type { StatusTone } from "#/components/status-badge";
import { dots, elapsed } from "#/lib/format";
import type { TaskKind, TaskTrigger } from "#/lib/task";
import type { TaskRunView } from "#/server/tasks";

const TRIGGER_LABEL: Record<TaskTrigger, string> = {
	schedule: "定时计划",
	admin: "管理员手动发起",
	cli: "命令行",
	result: "外部结果提交",
	import: "简历资料发布",
};

/** 三种任务在管理页上的名字。 */
export const TASK_NAME: Record<TaskKind, string> = {
	sync: "同步",
	derive: "解析",
	review: "整理",
};

/** 一次任务运行的结果：那一行的标题和它的状态。 */
export const RUN_STATUS: Record<
	TaskRunView["outcome"],
	{ label: string; tone: StatusTone }
> = {
	running: { label: "正在运行", tone: "running" },
	interrupted: { label: "中断", tone: "interrupted" },
	failed: { label: "失败", tone: "error" },
	done: { label: "成功", tone: "success" },
};

/** 一次运行用了多久；还在跑、中断的和不到一秒就结束的不写。 */
export function runTook(run: Pick<TaskRunView, "seconds">) {
	return run.seconds ? `用时 ${elapsed(run.seconds)}` : null;
}

/** 一次运行在运行记录里的那一行：处理了多少、用了多久。 */
export function runSummary(run: Pick<TaskRunView, "processed" | "seconds">) {
	return dots(
		run.processed === null ? null : `已处理 ${run.processed} 段`,
		runTook(run),
	);
}

/** 这次运行是谁、从哪发起的：只在日志里写，运行记录那一行不写。 */
export function runOrigin(
	run: Pick<TaskRunView, "source" | "trigger" | "requestedBy">,
) {
	return dots(
		run.requestedBy
			? `${run.requestedBy}手动发起`
			: run.trigger
				? TRIGGER_LABEL[run.trigger]
				: "来源未记录",
		run.source ? `数据源 ${run.source}` : null,
	);
}
