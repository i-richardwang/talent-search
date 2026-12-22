import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { followRunStream } from "#/routes/-lib/run-stream";
import { remembered } from "#/routes/-lib/viewer";

type Event = { type: "step" | "done"; n: number };

const original = globalThis.fetch;
afterEach(() => {
	globalThis.fetch = original;
});

const frames = (...events: [seq: number, event: Event][]) =>
	new Response(
		events
			.map(([seq, event]) => `id: ${seq}\ndata: ${JSON.stringify(event)}\n\n`)
			.join(""),
	);
const step = (n: number): [number, Event] => [n, { type: "step", n }];
const done = (n: number): [number, Event] => [n, { type: "done", n }];

/** 依次给出这些回应，记下每次请求的地址。 */
function answers(...responses: (() => Response)[]) {
	const asked: string[] = [];
	globalThis.fetch = (async (url: string) => {
		asked.push(url);
		const next = responses.shift();
		assert.ok(next, `多出来的请求：${url}`);
		return next();
	}) as unknown as typeof fetch;
	return asked;
}

function follow(
	options: Partial<Parameters<typeof followRunStream<Event>>[0]> = {},
) {
	const got: number[] = [];
	const finished = followRunStream<Event>({
		failed: "没有回应",
		isTerminal: (event) => event.type === "done",
		onEvent: (event) => got.push(event.n),
		signal: new AbortController().signal,
		url: (afterSeq) => `/run?afterSeq=${afterSeq}`,
		...options,
	});
	return { finished, got };
}

test("没等到结束就断了：带着最后的序号续读，重复送来的不再交付", async () => {
	const asked = answers(
		() => frames(step(1), step(2)),
		() => frames(step(2), step(3), done(4)),
	);
	const { finished, got } = follow();
	await finished;
	assert.deepEqual(asked, ["/run?afterSeq=0", "/run?afterSeq=2"]);
	assert.deepEqual(got, [1, 2, 3, 4]);
});

test("服务端暂时出错会再连，明确拒绝就直接给出原因", async () => {
	const asked = answers(
		() => new Response("", { status: 502 }),
		() => frames(done(1)),
	);
	const recovered = follow();
	await recovered.finished;
	assert.deepEqual(recovered.got, [1]);
	assert.equal(asked.length, 2);

	const refused = answers(() => new Response("找不到", { status: 404 }));
	await assert.rejects(follow().finished, /找不到/);
	assert.equal(refused.length, 1);
});

test("发起请求没成功就报错，不会改去订阅上一次运行", async () => {
	let subscribed = 0;
	const { finished, got } = follow({
		open: async () => new Response("", { status: 503 }),
		url: () => {
			subscribed++;
			return "/run";
		},
	});
	await assert.rejects(finished, /没有回应/);
	assert.equal(subscribed, 0);
	assert.deepEqual(got, []);
});

test("当前账号只取一次；取空、取失败和清除之后重新取", async () => {
	const results: (() => Promise<string | null>)[] = [
		async () => null,
		async () => {
			throw new Error("断网");
		},
		async () => "甲",
		async () => "乙",
	];
	let calls = 0;
	const user = remembered(() => {
		const load = results[calls++];
		assert.ok(load);
		return load();
	});
	assert.equal(await user.get(), null);
	await assert.rejects(user.get(), /断网/);
	assert.deepEqual(await Promise.all([user.get(), user.get()]), ["甲", "甲"]);
	assert.equal(await user.get(), "甲");
	assert.equal(calls, 3);
	user.clear();
	assert.equal(await user.get(), "乙");
});

test("清除之前发出的读取晚到，不会盖掉清除之后的结果", async () => {
	const first = Promise.withResolvers<string>();
	const loads = [first.promise, Promise.resolve("新账号")];
	const user = remembered(() => loads.shift() ?? Promise.reject());
	const stale = user.get();
	user.clear();
	const fresh = user.get();
	first.resolve("旧账号");
	assert.equal(await stale, "旧账号");
	assert.equal(await fresh, "新账号");
	assert.equal(await user.get(), "新账号");
});
