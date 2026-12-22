import assert from "node:assert/strict";
import { after, afterEach, before, test } from "node:test";
import { UI_ORIGIN } from "#/kernel/audit";
import type { QueryCondition, SearchSpec } from "#/kernel/search/query";
import type { VerifyWindow } from "#/kernel/search/verification";
import { answerChat, judged, ModelFault, OWNER, seed, setup } from "./fixture";

const teardown = await setup();
after(teardown);
const { createTurn, settleCompile } = await import(
	"#/capabilities/search/turn-store"
);
const { execute } = await import("#/capabilities/search/execute");
const { loadVerificationPlan } = await import("#/capabilities/search/verify");
const { verifyTurn } = await import("#/agents/search/verify");
const { saveVerdicts } = await import("#/capabilities/search/judged");
const { db } = await import("#/platform/db");
const { sql } = await import("drizzle-orm");

type Selection = Parameters<typeof verifyTurn>[2];
type Prompted = {
	criterion: string;
	segments: { n: number; text: string }[];
};
const yes = { verdict: "fit", score: 90, reason: "本人负责" };
const partly = { verdict: "borderline", score: 40, reason: "只参与一部分" };
const no = { verdict: "unfit", reason: "没有做过" };

const tick = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
let restore = () => {};
afterEach(() => restore());
/** 逐段作答并记下每次请求；答 null 时整次请求都不成。 */
function answering(
	answer: (text: string, criterion: string) => unknown,
	hold: (request: Prompted) => Promise<unknown> | undefined = () => undefined,
) {
	const asked: Prompted[] = [];
	restore = answerChat(async (_, prompt) => {
		const request = JSON.parse(prompt) as Prompted;
		asked.push(request);
		await hold(request);
		const items = request.segments.map(({ n, text }) => {
			const item = answer(text, request.criterion);
			return item instanceof ModelFault || item === null
				? item
				: { n, ...(item as object) };
		});
		return (
			items.find((item) => item instanceof ModelFault) ?? {
				items: items.includes(null) ? [] : items,
			}
		);
	});
	return asked;
}

async function turnOf(...conditions: QueryCondition[]) {
	const { turnId, compile } = await createTurn(
		OWNER,
		{ kind: "sentence", text: "合成需求" },
		UI_ORIGIN,
	);
	assert.ok(compile);
	const spec: SearchSpec = { conditions };
	await settleCompile(compile, { spec }, []);
	const list = async (view: "roster" | "excluded" | "pool" = "roster") => {
		const outcome = await execute(spec, turnId, {}, 500, view);
		assert.ok(outcome.order === "evidence");
		return outcome;
	};
	const idsIn = async (view: "roster" | "excluded" | "pool") =>
		(await list(view)).results.map((r) => r.person.personId);
	const verify = async (selection: Selection, signal?: AbortSignal) => {
		const windows: VerifyWindow[] = [];
		const seen: number[] = [];
		const counts = await verifyTurn(OWNER, turnId, selection, {
			signal,
			onProgress: (p, window) => {
				seen.push(p.done);
				if (window) windows.push(window);
			},
		});
		assert.ok(counts);
		assert.ok(windows.length <= 1, "这一截只随第一次进度给出");
		return { counts, window: windows[0], seen };
	};
	return { turnId, list, idsIn, verify };
}

const saved = async (criterion: string) => {
	const { criterionKey } = await import("#/capabilities/search/verdict");
	const { rows } = await db.execute<{
		output: { verdict: string; score: number | null; reason: string };
	}>(sql`select output from conclusion
		where kind = 'assess' and input_key like ${`${criterionKey(criterion)}:%`}
		order by input_key`);
	return rows.map((row) => row.output);
};

const STUCK = "QC-003";
before(async () => {
	await seed([
		...Array.from({ length: 8 }, (_, i) => ({
			personId: `RD-${i}`,
			name: `研发样例${i}`,
			segments: [
				{ title: "研发", months: 12, description: `职责${i}，做研发` },
			],
		})),
		...Array.from({ length: 170 }, (_, i) => ({
			personId: `QC-${String(i).padStart(3, "0")}`,
			name: `质检样例${i}`,
			segments: [{ title: "质检", department: `质检${i}组`, months: 12 }],
		})),
		{
			personId: "PM-1",
			name: "产品样例",
			segments: [
				{ title: "产品", months: 20, description: "产品甲，做产品" },
				{ title: "产品", months: 20, description: "产品乙，做产品" },
			],
		},
	]);
});

test("读完一批就落盘一批：七人读完、一人卡住时中止，七人的结论全在，接着读只问剩下的一人", async () => {
	const criterion = "逐批落盘";
	const t = await turnOf(judged("rd", ["研发"], criterion));
	const held = Promise.withResolvers<void>();
	const stop = new AbortController();
	const asked = answering(
		() => yes,
		({ segments }) =>
			segments[0]?.text.includes("职责7，") ? held.promise : undefined,
	);
	try {
		const running = t.verify({ mode: "frontier" }, stop.signal);
		while ((await saved(criterion)).length < 7) await tick(5);
		assert.equal((await t.list()).total, 7, "还没收尾，名单上已经有七个人");
		stop.abort();
		const { counts, seen } = await running;
		assert.deepEqual(counts, { verified: 7, cached: 0, failed: 0 });
		assert.deepEqual(seen, [0, 1, 2, 3, 4, 5, 6, 7], "每读完一人报一次");
	} finally {
		held.resolve();
	}
	assert.equal((await saved(criterion)).length, 7);
	asked.length = 0;
	const rest = await t.verify({ mode: "frontier" });
	assert.deepEqual(rest.counts, { verified: 1, cached: 7, failed: 0 });
	assert.equal(asked.length, 1);
	assert.match(asked[0]?.segments[0]?.text ?? "", /职责7，/);
});

test("一个人一直读不成：不挡接着看与查看不符；重试只重问上次那一截里没读成的，绝不多看别人", async () => {
	const t = await turnOf(judged("qc", ["质检"], "卡住的人"));
	const stuck = `质检${Number(STUCK.slice(3))}组`;
	let broken = true;
	const asked = answering((text) => {
		if (text.includes(stuck)) return broken ? null : yes;
		return Number(/质检(\d+)组/.exec(text)?.[1]) % 2 ? no : yes;
	});
	const textsOf = () => asked.flatMap((r) => r.segments.map((s) => s.text));
	const queue = await t.idsIn("pool");
	const at = queue.indexOf(STUCK);
	assert.ok(at >= 0 && at < 150);

	const first = await t.verify({ mode: "frontier" });
	assert.deepEqual(first.counts, { verified: 149, cached: 0, failed: 1 });
	const { window } = first;
	assert.deepEqual([window?.start, window?.end], [0, 150]);
	assert.ok(window);
	const { queueHash } = window;
	assert.ok((await t.idsIn("excluded")).length > 0, "不符的人当场能看");

	// 重试：只问卡住的那一个。
	asked.length = 0;
	const retried = await t.verify({ mode: "retry", ...window });
	assert.deepEqual(retried.counts, { verified: 0, cached: 0, failed: 1 });
	assert.deepEqual(retried.window, window);
	assert.deepEqual(new Set(textsOf()).size, 1);
	assert.ok(textsOf().every((text) => text.includes(stuck)));

	// 接着看：从上次的尾巴往后，读得到后面全部二十人，不被卡住的人占位。
	asked.length = 0;
	const more = await t.verify({ mode: "more", after: window.end, queueHash });
	assert.deepEqual(more.counts, { verified: 20, cached: 0, failed: 0 });
	assert.deepEqual([more.window?.start, more.window?.end], [150, 170]);
	assert.ok(textsOf().every((text) => !text.includes(stuck)));

	// 后面这一截已经读完，再重试它什么也不问；候选人换过一批的旧位置同样不问。
	asked.length = 0;
	assert.ok(more.window);
	const settled = await t.verify({ mode: "retry", ...more.window });
	assert.deepEqual(settled.counts, { verified: 0, cached: 0, failed: 0 });
	const moved = await t.verify({ mode: "retry", ...window, queueHash: "旧的" });
	assert.deepEqual(moved.counts, { verified: 0, cached: 0, failed: 0 });
	assert.deepEqual(moved.window, { queueHash, start: 0, end: 0 });
	assert.equal(asked.length, 0);

	// 后面没有人了，再接着看就回头补卡住的那一个。
	broken = false;
	const back = await t.verify({ mode: "more", after: 170, queueHash });
	assert.deepEqual(back.counts, { verified: 1, cached: 0, failed: 0 });
	assert.ok(textsOf().every((text) => text.includes(stuck)));
	assert.deepEqual(await t.idsIn("pool"), queue, "先后始终不变");
	assert.equal((await t.list()).remaining, 0);
});

test("密钥不对时立刻停手：只有已经发出的几次请求，其余的人不再问，都算没读成", async () => {
	const t = await turnOf(judged("qc", ["质检"], "密钥不对"));
	for (const status of [401, 403]) {
		const asked = answering(() => new ModelFault(status));
		const { counts } = await t.verify({ mode: "frontier" });
		assert.deepEqual(counts, { verified: 0, cached: 0, failed: 150 });
		assert.ok(asked.length <= 4, `${status} 发了 ${asked.length} 次`);
		assert.ok(
			asked.every((r) => r.segments.length > 1),
			"不拆开重问",
		);
		restore();
	}
});

test("端点限流时每一批只有它自己的那次重发，不拆成逐人请求", async () => {
	const t = await turnOf(judged("qc", ["质检"], "端点限流"));
	const asked = answering(() => new ModelFault(429));
	const { counts } = await t.verify({ mode: "frontier" });
	assert.deepEqual(counts, { verified: 0, cached: 0, failed: 150 });
	const batches = Math.ceil(150 / 12);
	assert.equal(asked.length, batches * 2);
	assert.equal(
		asked.reduce((n, r) => n + r.segments.length, 0),
		150 * 2,
	);
});

test("剩下的经历全部符合也凑不够时长：不发请求，直接归入不符", async () => {
	const criterion = "凑不够时长";
	const t = await turnOf(judged("pm", ["产品"], criterion, { minMonths: 36 }));
	const plan = await loadVerificationPlan(OWNER, t.turnId, {
		mode: "frontier",
	});
	assert.ok(plan?.ready);
	const pending = plan.people[0]?.claims[0]?.pending ?? [];
	assert.equal(pending.length, 2);
	await saveVerdicts([
		{
			criterion,
			content: pending[0]?.content ?? "",
			verdict: "unfit",
			score: null,
			quote: null,
			reason: "没有做过",
		},
	]);
	const asked = answering(() => yes);
	const { counts } = await t.verify({ mode: "frontier" });
	assert.deepEqual(counts, { verified: 0, cached: 1, failed: 0 });
	assert.equal(asked.length, 0);
	assert.deepEqual(await t.idsIn("excluded"), ["PM-1"]);
	const outcome = await t.list();
	assert.deepEqual([outcome.unread, outcome.remaining], [0, 0]);
});

test("重新核验：两条必须项有一条没读成时，两条旧结论都原样保留；都读成才一起换掉", async () => {
	const [a, b] = ["整组替换甲", "整组替换乙"];
	const t = await turnOf(judged("a", ["研发"], a), judged("b", ["研发"], b));
	const people = { mode: "people", personIds: ["RD-0"] } as const;
	answering(() => yes);
	await t.verify(people);
	const verdicts = async () =>
		[...(await saved(a)), ...(await saved(b))].map((v) => v.verdict);
	assert.deepEqual(await verdicts(), ["fit", "fit"]);

	const half = answering((_, criterion) => (criterion === b ? null : partly));
	const failed = await t.verify({ ...people, force: true });
	assert.deepEqual(failed.counts, { verified: 0, cached: 0, failed: 1 });
	assert.ok(half.some((r) => r.criterion === a));
	assert.deepEqual(await verdicts(), ["fit", "fit"], "读成的那条也不单独换");
	assert.equal((await t.list()).results[0]?.verification.claims[0]?.score, 90);

	answering(() => partly);
	const clean = await t.verify({ ...people, force: true });
	assert.deepEqual(clean.counts, { verified: 1, cached: 0, failed: 0 });
	assert.deepEqual(await verdicts(), ["borderline", "borderline"]);
});

test("重新核验时已确定不符就写入并停下，后面的条件不再问；半途中止则什么都不写", async () => {
	const [a, b] = ["提前定下甲", "提前定下乙"];
	const t = await turnOf(judged("a", ["研发"], a), judged("b", ["研发"], b));
	const people = { mode: "people", personIds: ["RD-1"], force: true } as const;
	answering(() => yes);
	await t.verify(people);

	const held = Promise.withResolvers<void>();
	const entered = Promise.withResolvers<void>();
	const stop = new AbortController();
	answering(
		() => partly,
		({ criterion }) => {
			if (criterion !== b) return undefined;
			entered.resolve();
			return held.promise;
		},
	);
	const running = t.verify(people, stop.signal);
	await entered.promise;
	stop.abort();
	const { counts } = await running;
	held.resolve();
	assert.deepEqual(counts, { verified: 0, cached: 0, failed: 0 });
	assert.equal((await saved(a))[0]?.verdict, "fit", "甲已读出新结论，但没写");

	const asked = answering(() => no);
	assert.equal((await t.verify(people)).counts.verified, 1);
	assert.deepEqual(
		asked.map((r) => r.criterion),
		[a],
	);
	assert.equal((await saved(a))[0]?.verdict, "unfit");
	assert.equal((await saved(b))[0]?.verdict, "fit");
	assert.deepEqual(await t.idsIn("excluded"), ["RD-1"]);
});

test("重新核验与自动核验各读各的；连点两次按先后排队，最后点的那次作数", async () => {
	const criterion = "连点两次";
	const t = await turnOf(judged("rd", ["研发"], criterion));
	const only = { mode: "people", personIds: ["RD-2"] } as const;
	const first = Promise.withResolvers<void>();
	let calls = 0;
	let running = 0;
	let peak = 0;
	restore = answerChat(async () => {
		const at = ++calls;
		peak = Math.max(peak, ++running);
		if (at === 1) await first.promise;
		else await tick(10);
		running--;
		return { items: [{ n: 1, ...yes, score: 75 + 5 * at }] };
	});
	const normal = t.verify(only);
	while (calls < 1) await tick(2);
	const forced = [1, 2].map(() => t.verify({ ...only, force: true }));
	const results = await Promise.all(forced);
	assert.ok(results.every((r) => r.counts.verified === 1));
	assert.equal(calls, 3, "自动核验还在途，两次重新核验各自发了一次请求");
	assert.equal(peak, 2, "同一个人的两次重新核验一前一后");
	assert.equal((await saved(criterion))[0]?.score, 90);
	// 更早发起的自动核验后返回，不盖掉重新核验的结论。
	first.resolve();
	await normal;
	assert.equal((await saved(criterion))[0]?.score, 90);
});
