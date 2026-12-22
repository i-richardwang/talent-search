import "@tanstack/react-start/server-only";
import { pool } from "#/platform/db";
import { abortHeldRuns } from "#/platform/db/run";
import { stopQueue } from "#/platform/jobs/queue";

const SIGNALS = ["SIGTERM", "SIGINT"] as const;
type Signals = Pick<NodeJS.Process, "once" | "exit">;

// 挂载到 globalThis，开发服务器热重载重新执行入口模块时不重复挂监听。
const REGISTERED = Symbol.for("talent-search.shutdown");
const registry = globalThis as { [REGISTERED]?: true };

/**
 * 先让在跑的运行停手并写下结束状态，再停队列，最后关连接池：前两步都还要写库。
 * 收尾失败也退出，不让进程挂着不走。
 */
export async function shutdown(): Promise<number> {
	let code = 0;
	for (const close of [abortHeldRuns, stopQueue, () => pool.end()]) {
		try {
			await close();
		} catch (error) {
			console.error("停止服务时出错：", error);
			code = 1;
		}
	}
	return code;
}

/**
 * 收到终止信号后收尾再退出，每个进程只登记一次。监听只响应第一次信号，
 * 收尾期间再发一次信号按系统默认方式立即终止。
 */
export function registerShutdown(
	target: Signals = process,
	close: () => Promise<number> = shutdown,
): boolean {
	if (registry[REGISTERED]) return false;
	registry[REGISTERED] = true;
	let closing = false;
	for (const signal of SIGNALS)
		target.once(signal, () => {
			if (closing) return;
			closing = true;
			void close().then((code) => target.exit(code));
		});
	return true;
}
