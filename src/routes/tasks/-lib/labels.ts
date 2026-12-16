import type { TaskRunView } from "#/capabilities/corpus/tasks";
import type { StatusTone } from "#/components/status-badge";
import { dots, elapsed } from "#/kernel/format";
import type { TaskKind, TaskTrigger } from "#/kernel/task";

const TRIGGER_LABEL: Record<TaskTrigger, string> = {
	schedule: "定时计划",
	admin: "管理员手动发起",
	cli: "命令行",
	result: "外部结果提交",
	import: "简历资料发布",
};

export const TASK_NAME: Record<TaskKind, string> = {
	sync: "同步",
	derive: "解析",
	review: "整理",
};

export const RUN_STATUS: Record<
	TaskRunView["outcome"],
	{ label: string; tone: StatusTone }
> = {
	running: { label: "正在运行", tone: "running" },
	interrupted: { label: "中断", tone: "interrupted" },
	failed: { label: "失败", tone: "error" },
	done: { label: "成功", tone: "success" },
};

export function runTook(run: Pick<TaskRunView, "seconds">) {
	return run.seconds ? `用时 ${elapsed(run.seconds)}` : null;
}

export function runSummary(run: Pick<TaskRunView, "processed" | "seconds">) {
	return dots(
		run.processed === null ? null : `已处理 ${run.processed} 段`,
		runTook(run),
	);
}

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
