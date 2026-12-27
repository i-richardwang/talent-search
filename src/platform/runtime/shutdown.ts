import "@tanstack/react-start/server-only";
import { pool } from "#/platform/db";
import { abortHeldRuns } from "#/platform/db/run";
import { stopQueue } from "#/platform/jobs/queue";

const SIGNALS = ["SIGTERM", "SIGINT"] as const;
type Signals = Pick<NodeJS.Process, "once" | "exit">;

const DRAIN_GRACE_MS = 5_000;

// 挂载到 globalThis，开发服务器热重载重新执行入口模块时不重复挂监听。
const REGISTERED = Symbol.for("talent-search.shutdown");
/**
 * 托管 HTTP 监听的生产入口在此登记：调用即不再接新请求，返回的承诺在在途请求都结束后兑现。
 * 入口在构建产物之外，只能经 globalThis 约定，不能互相 import。
 */
const BEFORE_SHUTDOWN = Symbol.for("talent-search.before-shutdown");
const SHUTDOWN_SIGNAL = Symbol.for("talent-search.shutdown-signal");
const registry = globalThis as {
	[REGISTERED]?: true;
	[BEFORE_SHUTDOWN]?: () => unknown;
	[SHUTDOWN_SIGNAL]?: AbortController;
};

export function shutdownSignal(): AbortSignal {
	registry[SHUTDOWN_SIGNAL] ??= new AbortController();
	return registry[SHUTDOWN_SIGNAL].signal;
}

type Closers = {
	abortRuns: () => Promise<void>;
	stopQueue: () => Promise<void>;
	endPool: () => Promise<void>;
};
const CLOSERS: Closers = {
	abortRuns: () => abortHeldRuns(),
	stopQueue,
	endPool: () => pool.end(),
};

function within(work: Promise<unknown>, ms: number): Promise<void> {
	return new Promise((resolve) => {
		const timer = setTimeout(resolve, ms);
		void work.finally(() => {
			clearTimeout(timer);
			resolve();
		});
	});
}

/**
 * 先停止接新请求，再让在跑的运行停手并写下结束状态，然后停队列，最后关连接池：中间两步都还要写库。
 * 在途请求放到关连接池之前才等：跟随运行的事件流要等运行停手才结束，先等它会卡住后面的收尾。
 * 收尾失败也退出，不让进程挂着不走。
 */
export async function shutdown(
	closers: Closers = CLOSERS,
	drainMs = DRAIN_GRACE_MS,
): Promise<number> {
	let code = 0;
	registry[SHUTDOWN_SIGNAL] ??= new AbortController();
	registry[SHUTDOWN_SIGNAL].abort(new Error("服务正在退出"));
	const failed = (error: unknown) => {
		console.error("停止服务时出错：", error);
		code = 1;
	};
	const drained = new Promise((resolve) =>
		resolve(registry[BEFORE_SHUTDOWN]?.()),
	).catch(failed);
	for (const close of [
		closers.abortRuns,
		closers.stopQueue,
		() => within(drained, drainMs),
		closers.endPool,
	]) {
		try {
			await close();
		} catch (error) {
			failed(error);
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
