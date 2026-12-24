import assert from "node:assert/strict";
import { test } from "node:test";
import { gate, singleflight } from "#/kernel/concurrent";

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

test("并发上限每次放行时现取：调大立刻放行排队者，调小等在途降到新上限以下", async () => {
	let limit = 1;
	const run = gate(() => limit);
	const releases: (() => void)[] = [];
	let running = 0;
	const started: number[] = [];
	const work = (n: number) =>
		run(async () => {
			started.push(n);
			running++;
			await new Promise<void>((resolve) => releases.push(resolve));
			running--;
		});
	const all = [1, 2, 3, 4].map(work);
	await tick();
	assert.deepEqual(started, [1]);
	limit = 3;
	const extra = work(5);
	await tick();
	assert.deepEqual(started, [1, 2, 3], "新请求到来时按新上限补满，先到先得");
	limit = 1;
	releases[0]?.();
	releases[1]?.();
	await tick();
	assert.equal(running, 1, "在途两份高于新上限，不再放行");
	assert.deepEqual(started, [1, 2, 3]);
	releases[2]?.();
	await tick();
	assert.deepEqual(started, [1, 2, 3, 4]);
	releases[3]?.();
	await tick();
	releases[4]?.();
	await Promise.all([...all, extra]);
	assert.deepEqual(started, [1, 2, 3, 4, 5]);
});

test("排队时取消只退出自己，不占用也不泄漏名额", async () => {
	const run = gate(1);
	const hold = Promise.withResolvers<void>();
	const first = run(() => hold.promise);
	const stop = new AbortController();
	const queued = run(async () => "不该执行", stop.signal);
	stop.abort(new Error("不等了"));
	await assert.rejects(queued, /不等了/);
	hold.resolve();
	await first;
	assert.equal(await run(async () => "空闲"), "空闲");
});

test("同键只执行一次：一份工作产出多个键，订阅者各取所需", async () => {
	const flights = singleflight<string>();
	let calls = 0;
	const done = Promise.withResolvers<readonly [string, string]>();
	const ended = flights.launch(["a", "b"], async (_, publish) => {
		calls++;
		const [a, b] = await done.promise;
		publish("a", a);
		publish("b", b);
	});
	assert.ok(flights.has("a") && !flights.has("c"));
	assert.ok(flights.has("b"));
	const joined = Promise.all([
		flights.join("b"),
		flights.join("a"),
		flights.join("b"),
	]);
	done.resolve(["甲", "乙"]);
	assert.deepEqual(await joined, ["乙", "甲", "乙"]);
	await ended;
	assert.equal(calls, 1);
	assert.ok(!flights.has("a") && !flights.has("b"), "结束即清理");
	await assert.rejects(flights.join("a"));
});

test("一个订阅者取消只退出自己；全部取消才中止工作并立刻让出键位", async () => {
	const flights = singleflight<string>();
	let aborted: AbortSignal | undefined;
	const done = Promise.withResolvers<readonly string[]>();
	flights.launch(["k"], async (signal, publish) => {
		aborted = signal;
		publish("k", (await done.promise)[0] ?? "");
	});
	const a = new AbortController();
	const b = new AbortController();
	const first = flights.join("k", a.signal);
	const second = flights.join("k", b.signal);
	a.abort(new Error("甲走了"));
	await assert.rejects(first, /甲走了/);
	assert.equal(aborted?.aborted, false, "还有人在等");
	assert.ok(flights.has("k"));
	done.resolve(["结论"]);
	assert.equal(await second, "结论");

	const pending = Promise.withResolvers<readonly string[]>();
	let stopped: AbortSignal | undefined;
	flights.launch(["k"], async (signal) => {
		stopped = signal;
		signal.addEventListener("abort", () => pending.reject(signal.reason));
		await pending.promise;
	});
	const c = new AbortController();
	const d = new AbortController();
	const waits = [flights.join("k", c.signal), flights.join("k", d.signal)];
	c.abort(new Error("丙走了"));
	assert.equal(stopped?.aborted, false);
	d.abort(new Error("丁走了"));
	assert.equal(stopped?.aborted, true, "没有人等了");
	assert.ok(!flights.has("k"), "后来者不会接到一份已中止的工作");
	await assert.rejects(waits[0] ?? Promise.resolve(), /丙走了/);
	await assert.rejects(waits[1] ?? Promise.resolve(), /丁走了/);
	const gone = new AbortController();
	gone.abort(new Error("早就取消"));
	flights.launch(["k"], async (_, publish) => publish("k", "新的"));
	const late = flights.join("k", gone.signal);
	const fresh = flights.join("k");
	await assert.rejects(late, /早就取消/);
	assert.equal(await fresh, "新的");
});

test("失败不留存：同键下一次重新执行", async () => {
	const flights = singleflight<number>();
	flights.launch(["k"], async () => {
		throw new Error("坏了");
	});
	await assert.rejects(flights.join("k"), /坏了/);
	assert.ok(!flights.has("k"));
	flights.launch(["k"], async (_, publish) => publish("k", 7));
	assert.equal(await flights.join("k"), 7);
});

test("先交付的键不等同一次工作的其他键，已完成的订阅不会挡住最后一次取消", async () => {
	const flights = singleflight<string>();
	const first = Promise.withResolvers<void>();
	const close = Promise.withResolvers<void>();
	let stopped: AbortSignal | undefined;
	const done = flights.launch(["a", "b"], async (signal, publish) => {
		stopped = signal;
		await first.promise;
		publish("a", "已完成");
		publish("a", "不改判");
		await close.promise;
	});
	const waiting = new AbortController();
	const a = flights.join("a");
	const b = flights.join("b", waiting.signal);
	first.resolve();
	assert.equal(await a, "已完成");
	assert.equal(await flights.join("a"), "已完成");
	assert.equal(stopped?.aborted, false);
	waiting.abort(new Error("不再等待乙"));
	assert.equal(stopped?.aborted, true);
	await assert.rejects(b, /不再等待乙/);
	close.resolve();
	await done;
});

test("发起方退出后，只剩下的借用键答完就中止余下的工作", async () => {
	const flights = singleflight<number>();
	const first = Promise.withResolvers<void>();
	const leaving = new AbortController();
	let stopped: AbortSignal | undefined;
	const done = flights.launch(
		["a", "b"],
		async (signal, publish) => {
			stopped = signal;
			await first.promise;
			publish("b", 2);
		},
		leaving.signal,
	);
	const a = flights.join("a", leaving.signal);
	const b = flights.join("b", leaving.signal);
	const other = flights.join("b");
	leaving.abort(new Error("离开了"));
	await Promise.all([a, b, done].map((p) => assert.rejects(p, /离开了/)));
	assert.equal(stopped?.aborted, false);
	first.resolve();
	assert.equal(await other, 2);
	assert.equal(stopped?.aborted, true);
});

test("正常答齐后等待流收尾，收尾之前调用方离开仍要终止这次请求", async () => {
	const flights = singleflight<number>();
	const caller = new AbortController();
	const close = Promise.withResolvers<void>();
	let stopped: AbortSignal | undefined;
	const done = flights.launch(
		["a", "b"],
		async (signal, publish) => {
			stopped = signal;
			publish("a", 1);
			publish("b", 2);
			await close.promise;
		},
		caller.signal,
	);
	assert.deepEqual(
		await Promise.all([flights.join("a"), flights.join("b")]),
		[1, 2],
	);
	assert.equal(stopped?.aborted, false);
	caller.abort(new Error("最后离开"));
	assert.equal(stopped?.aborted, true);
	assert.equal(flights.has("a"), false);
	close.resolve();
	await assert.rejects(done, /最后离开/);
});

test("同批仍在运行时，已无人等待和已失败的键都能立即重新发起", async () => {
	const flights = singleflight<number>((n) => n > 0);
	const leave = new AbortController();
	const held = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	const original = flights.launch(
		["a", "b", "c"],
		async (_, publish, needed) => {
			await held.promise;
			assert.equal(needed("a"), false);
			publish("b", 0);
			await release.promise;
			publish("c", 3);
		},
	);
	const a = flights.join("a", leave.signal);
	const b = flights.join("b");
	const c = flights.join("c");
	leave.abort(new Error("退出"));
	held.resolve();
	await assert.rejects(a, /退出/);
	assert.equal(await b, 0);
	assert.ok(!flights.has("a") && !flights.has("b") && flights.has("c"));
	const next = Promise.withResolvers<void>();
	const fresh = flights.launch(["a", "b"], async (_, publish) => {
		await next.promise;
		publish("a", 1);
		publish("b", 2);
	});
	release.resolve();
	await original;
	assert.equal(await c, 3);
	const current = Promise.all([flights.join("a"), flights.join("b")]);
	next.resolve();
	assert.deepEqual(await current, [1, 2]);
	await fresh;
});
