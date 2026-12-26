import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mock, test } from "node:test";
import { positiveInt } from "#/kernel/env";

// 只验证连接池配置与收尾顺序，不建立任何数据库连接。
process.env.DATABASE_URL ??= "postgres://shutdown-test.invalid/none";
delete process.env.PG_POOL_MAX;
const { pool } = await import("#/platform/db");
const { startQueue, stopQueue } = await import("#/platform/jobs/queue");
const { registerShutdown, shutdown, shutdownSignal } = await import(
	"#/platform/runtime/shutdown"
);

test("连接池有上限与超时，空闲连接出错只记日志不让进程退出", () => {
	assert.equal(pool.options.max, 20);
	assert.equal(pool.options.idleTimeoutMillis, 30_000);
	assert.equal(pool.options.connectionTimeoutMillis, 10_000);
	for (const [raw, expected] of [
		["8", 8],
		["0", 20],
		["-3", 20],
		["2.5", 20],
		["many", 20],
		[undefined, 20],
	] as const)
		assert.equal(positiveInt(raw, 20), expected);
	const logged = mock.method(console, "error", () => {});
	try {
		assert.equal(pool.listenerCount("error"), 1);
		pool.emit("error", new Error("合成的空闲连接断开"));
		assert.equal(logged.mock.callCount(), 1);
	} finally {
		logged.mock.restore();
	}
});

test("队列启动失败后可以重新启动，停止是幂等的", async () => {
	let setups = 0;
	const failing = () => {
		setups++;
		return Promise.reject(new Error("合成的启动失败"));
	};
	await assert.rejects(startQueue(failing), /合成的启动失败/);
	await assert.rejects(startQueue(failing), /合成的启动失败/);
	assert.equal(setups, 2);
	const working = async () => {
		setups++;
	};
	await startQueue(working);
	await startQueue(working);
	assert.equal(setups, 3);
	await stopQueue();
	await stopQueue();
	await startQueue(working);
	assert.equal(setups, 4);
	await stopQueue();
});

test("终止信号只登记一次，收尾只跑一遍后按结果退出", async () => {
	const signals = new EventEmitter();
	const exits: number[] = [];
	let closes = 0;
	const target = {
		once: signals.once.bind(signals) as NodeJS.Process["once"],
		exit: ((code: number) => {
			exits.push(code);
		}) as NodeJS.Process["exit"],
	};
	const close = async () => {
		closes++;
		return 0;
	};
	assert.equal(registerShutdown(target, close), true);
	assert.equal(registerShutdown(target, close), false);
	assert.equal(signals.listenerCount("SIGTERM"), 1);
	assert.equal(signals.listenerCount("SIGINT"), 1);
	signals.emit("SIGTERM");
	signals.emit("SIGINT");
	await new Promise((resolve) => setImmediate(resolve));
	assert.equal(closes, 1);
	assert.deepEqual(exits, [0]);
});

test("收尾停掉队列并关闭连接池，中止停机信号，出错也给出退出码", async () => {
	const stop = shutdownSignal();
	assert.equal(stop.aborted, false);
	await startQueue(async () => {});
	assert.equal(await shutdown(), 0);
	assert.equal(stop.aborted, true);
	assert.equal(pool.ended, true);
	const logged = mock.method(console, "error", () => {});
	try {
		assert.equal(await shutdown(), 1);
		assert.equal(logged.mock.callCount(), 1);
	} finally {
		logged.mock.restore();
	}
});

const BEFORE_SHUTDOWN = Symbol.for("talent-search.before-shutdown");
const hooks = globalThis as { [BEFORE_SHUTDOWN]?: () => unknown };

function recordedClosers(order: string[]) {
	const step = (name: string) => async () => {
		order.push(name);
	};
	return {
		abortRuns: step("中止运行"),
		stopQueue: step("停队列"),
		endPool: step("关连接池"),
	};
}

test("入口登记的钩子最先执行，在途请求等到运行停手、队列停下之后、关连接池之前", async () => {
	const order: string[] = [];
	const drained = Promise.withResolvers<void>();
	hooks[BEFORE_SHUTDOWN] = () => {
		order.push("停止接新请求");
		return drained.promise.then(() => order.push("在途请求结束"));
	};
	try {
		const closers = recordedClosers(order);
		const stopQueue = closers.stopQueue;
		closers.stopQueue = async () => {
			await stopQueue();
			drained.resolve();
		};
		assert.equal(await shutdown(closers), 0);
		assert.deepEqual(order, [
			"停止接新请求",
			"中止运行",
			"停队列",
			"在途请求结束",
			"关连接池",
		]);
	} finally {
		delete hooks[BEFORE_SHUTDOWN];
	}
});

test("钩子抛错或拒绝时照常收尾并给出退出码 1，在途请求迟迟不结束也不卡住", async () => {
	const logged = mock.method(console, "error", () => {});
	try {
		for (const failing of [
			() => {
				throw new Error("合成的停止监听失败");
			},
			() => Promise.reject(new Error("合成的在途请求失败")),
		]) {
			const order: string[] = [];
			hooks[BEFORE_SHUTDOWN] = failing;
			assert.equal(await shutdown(recordedClosers(order)), 1);
			assert.deepEqual(order, ["中止运行", "停队列", "关连接池"]);
		}
		assert.equal(logged.mock.callCount(), 2);

		const order: string[] = [];
		hooks[BEFORE_SHUTDOWN] = () => new Promise(() => {});
		assert.equal(await shutdown(recordedClosers(order), 10), 0);
		assert.deepEqual(order, ["中止运行", "停队列", "关连接池"]);

		delete hooks[BEFORE_SHUTDOWN];
		const plain: string[] = [];
		assert.equal(await shutdown(recordedClosers(plain)), 0);
		assert.deepEqual(plain, ["中止运行", "停队列", "关连接池"]);
	} finally {
		delete hooks[BEFORE_SHUTDOWN];
		logged.mock.restore();
	}
});
