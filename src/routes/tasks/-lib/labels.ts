import { dots } from "#/lib/format";
import type { TaskKind, TaskTrigger } from "#/lib/task";
import type { StatusTone } from "#/routes/-components/status-badge";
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

/** 用时写成 `42s`、`3m 7s`、`1h 23m`、`1d 2h 5m`：一小时以内到秒，以上到分。 */
export function formatDuration(seconds: number): string {
	const units: [suffix: string, size: number][] = [
		["d", 86_400],
		["h", 3_600],
		["m", 60],
		["s", 1],
	];
	const last = seconds < 3_600 ? "s" : "m";
	const lastIndex = units.findIndex(([suffix]) => suffix === last);
	const first = units.findIndex(([, size]) => seconds >= size);
	const from = first === -1 ? lastIndex : Math.min(first, lastIndex);
	let rest = Math.max(0, seconds);
	return units
		.slice(from, lastIndex + 1)
		.map(([suffix, size]) => {
			const value = Math.floor(rest / size);
			rest -= value * size;
			return `${value}${suffix}`;
		})
		.join(" ");
}

export function runSummary(
	run: Pick<TaskRunView, "source" | "trigger" | "requestedBy" | "processed">,
) {
	return dots(
		run.requestedBy
			? `${run.requestedBy}手动发起`
			: run.trigger
				? TRIGGER_LABEL[run.trigger]
				: "来源未记录",
		run.source ? `数据源 ${run.source}` : null,
		run.processed === null ? null : `已处理 ${run.processed} 段`,
	);
}
