import { CodeBlock } from "#/components/ui/code-block";
import { Empty } from "#/components/ui/empty";
import type { TaskLog } from "#/server/tasks";
import { DetailDrawer } from "../../-components/detail-drawer";
import { runSummary, TASK_NAME } from "../-lib/labels";
export function RunLogDrawer({
	run,
	close,
}: {
	run: TaskLog;
	close: () => void;
}) {
	return (
		<DetailDrawer
			close={close}
			width="var(--container-log)"
			title={`${TASK_NAME[run.kind]} · ${run.startedAt} 开始`}
			description={runSummary(run)}
		>
			{run.log.length ? (
				<CodeBlock language="日志">{run.log.join("\n")}</CodeBlock>
			) : (
				<Empty title="没有日志" description="此次运行尚无输出。" />
			)}
		</DetailDrawer>
	);
}
