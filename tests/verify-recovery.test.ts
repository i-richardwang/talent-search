import assert from "node:assert/strict";
import { after, afterEach, before, test } from "node:test";
import { UI_ORIGIN } from "#/kernel/audit";
import type { QueryCondition, SearchSpec } from "#/kernel/search/query";
import type {
	VerifyProgress,
	VerifyWindow,
} from "#/kernel/search/verification";
import {
	AssessmentStream,
	answerChat,
	judged,
	ModelFault,
	OWNER,
	seed,
	segmentNumber,
	setup,
} from "./fixture";
import { listing } from "./listing";

const teardown = await setup();
after(teardown);
const { createTurn, settleCompile } = await import(
	"#/capabilities/search/turn-store"
);
const { execute } = listing(await import("#/capabilities/search/execute"));
const { loadVerificationPlan, queueHashOf, selectFrom } = await import(
	"#/capabilities/search/verify"
);
const { openVerification, verifyTurn } = await import("#/agents/search/verify");
const { saveVerdicts } = await import("#/capabilities/search/judged");
const { db, pool } = await import("#/platform/db");
const { sql } = await import("drizzle-orm");

type Selection = Parameters<typeof verifyTurn>[2];
type Prompted = {
	criterion: string;
	segments: { n: number; text: string }[];
};
const yes = { quote: null, verdict: "fit", score: 90, reason: "本人负责" };
const partly = {
	quote: null,
	verdict: "borderline",
	score: 40,
	reason: "只参与一部分",
};
const no = { score: null, quote: null, verdict: "unfit", reason: "没有做过" };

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
				elements: items.includes(null) ? [] : items,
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
		assert.ok(windows.length <= 1, "挑中的人只随第一次进度给出");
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

test("同批两人约束通过后及时通知名单变化，不等加分项也不提前算读完", async () => {
	const bonus = "额外质检经验";
	const exclude = "排除兼职质检";
	const t = await turnOf(
		judged("must", ["质检"], "独立承担质检"),
		judged("exclude", ["质检"], exclude, { mode: "exclude" }),
		judged("bonus", ["质检"], bonus, { mode: "boost" }),
	);
	const readingBonus = Promise.withResolvers<void>();
	const held = Promise.withResolvers<void>();
	answering(
		(_, criterion) => (criterion === exclude ? no : yes),
		({ criterion }) => {
			if (criterion !== bonus) return;
			readingBonus.resolve();
			return held.promise;
		},
	);
	const seen: VerifyProgress[] = [];
	const running = verifyTurn(
		OWNER,
		t.turnId,
		{ mode: "people", personIds: ["QC-001", "QC-002"] },
		{ onProgress: (p) => seen.push(p) },
	);
	try {
		await Promise.race([readingBonus.promise, running]);
		const initial = { total: 2, done: 0, confirmed: 0, excluded: 0, failed: 0 };
		assert.deepEqual(seen[0], initial);
		assert.ok(seen.some((p) => p.rosterChanged));
		assert.ok(seen.every((p) => p.done === 0));
		assert.deepEqual((await t.idsIn("roster")).sort(), ["QC-001", "QC-002"]);
		assert.equal((await saved(bonus)).length, 0);
	} finally {
		held.resolve();
		await running;
	}
	assert.deepEqual(seen.at(-1), {
		total: 2,
		done: 2,
		confirmed: 2,
		excluded: 0,
		failed: 0,
	});
});

test("只补加分项与强制重核不报新进名单", async () => {
	const t = await turnOf(
		judged("bonus", ["研发"], "附加研发经历", { mode: "boost" }),
	);
	const must = await turnOf(judged("must", ["研发"], "重新确认研发经历"));
	answering(() => yes);
	const seen: VerifyProgress[] = [];
	for (const [turn, force] of [
		[t, false],
		[must, true],
	] as const) {
		await verifyTurn(
			OWNER,
			turn.turnId,
			{ mode: "people", personIds: ["RD-1"], force },
			{ onProgress: (p) => seen.push(p) },
		);
	}
	assert.deepEqual(
		seen.map((p) => p.confirmed),
		[0, 1, 0, 1],
	);
	assert.ok(seen.every((p) => !p.rosterChanged));
});

test("一个人一直读不成：不挡接着看与查看不符；重试只重问上次挑中的人里没读成的，绝不多看别人", async () => {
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
	assert.ok(window);
	const { queueHash } = window;
	const upTo = (from: number, to: number) =>
		Array.from({ length: to - from }, (_, i) => from + i);
	assert.deepEqual(window, { queueHash, cursor: 150, picked: upTo(0, 150) });
	assert.ok((await t.idsIn("excluded")).length > 0, "不符的人当场能看");

	// 重试：只问卡住的那一个。
	asked.length = 0;
	const retried = await t.verify({
		mode: "retry",
		queueHash,
		positions: window.picked,
	});
	assert.deepEqual(retried.counts, { verified: 0, cached: 0, failed: 1 });
	assert.deepEqual(retried.window, { queueHash, cursor: 0, picked: [at] });
	assert.deepEqual(new Set(textsOf()).size, 1);
	assert.ok(textsOf().every((text) => text.includes(stuck)));

	// 接着看：从上次的尾巴往后，读得到后面全部二十人，不被卡住的人占位。
	asked.length = 0;
	const more = await t.verify({ mode: "more", after: 150, queueHash });
	assert.deepEqual(more.counts, { verified: 20, cached: 0, failed: 0 });
	assert.deepEqual(more.window, {
		queueHash,
		cursor: 170,
		picked: upTo(150, 170),
	});
	assert.ok(textsOf().every((text) => !text.includes(stuck)));

	// 后面这一批已经读完，再重试它什么也不问；候选人换过一批的旧位置、超出范围的位置同样不问。
	asked.length = 0;
	for (const [positions, hash] of [
		[upTo(150, 170), queueHash],
		[window.picked, "旧的"],
		[[170, 9999], queueHash],
	] as const) {
		const none = await t.verify({ mode: "retry", queueHash: hash, positions });
		assert.deepEqual(none.counts, { verified: 0, cached: 0, failed: 0 });
		assert.deepEqual(none.window, { queueHash, cursor: 0, picked: [] });
	}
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
	const requests = Map.groupBy(asked, (r) => JSON.stringify(r.segments));
	assert.equal(requests.size, Math.ceil(150 / 12));
	for (const attempts of requests.values()) assert.equal(attempts.length, 2);
	assert.equal(
		asked.reduce((n, r) => n + r.segments.length, 0),
		150 * 2,
	);
});

test("单并发、指定人选与重试都按十二段合批", async () => {
	const asked = answering(() => yes);
	for (const key of ["LLM_VERIFY_CONCURRENCY", "LLM_ASSESS_CONCURRENCY"]) {
		const t = await turnOf(judged("qc", ["质检"], `单并发${key}`));
		process.env[key] = "1";
		try {
			const { window } = await t.verify({ mode: "frontier" });
			assert.ok(window);
			assert.equal(asked[0]?.segments.length, 12);
			assert.equal(asked.length, Math.ceil(150 / 12));
			asked.length = 0;
		} finally {
			delete process.env[key];
		}
	}
	const positions = Array.from({ length: 12 }, (_, i) => i);
	const t = await turnOf(judged("qc", ["质检"], "点名合批"));
	const personIds = (await t.idsIn("pool")).slice(0, 12);
	await t.verify({ mode: "people", personIds });
	const retry = await turnOf(judged("qc", ["质检"], "重试合批"));
	const plan = await loadVerificationPlan(OWNER, retry.turnId, {
		mode: "frontier",
	});
	assert.ok(plan?.ready && plan.window);
	await retry.verify({
		mode: "retry",
		queueHash: plan.window.queueHash,
		positions,
	});
	assert.deepEqual(
		asked.map((batch) => batch.segments.length),
		[12, 12],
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
	restore = answerChat(async (_, prompt) => {
		const at = ++calls;
		peak = Math.max(peak, ++running);
		if (at === 1) await first.promise;
		else await tick(10);
		running--;
		return {
			elements: [{ n: segmentNumber(prompt), ...yes, score: 75 + 5 * at }],
		};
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

test("接上别人在途的、自己又新发的：自己那份读完当场落盘，随后断开也不丢", async () => {
	const criterion = "各自落盘";
	const t = await turnOf(judged("qc", ["质检"], criterion));
	const only = (...personIds: string[]) =>
		({ mode: "people", personIds }) as const;
	const held = Promise.withResolvers<void>();
	const entered = Promise.withResolvers<void>();
	const asked = answering(
		() => yes,
		({ segments }) => {
			if (!segments.some((s) => s.text.includes("质检1组"))) return undefined;
			entered.resolve();
			return held.promise;
		},
	);
	const leavingA = new AbortController();
	const leavingAB = new AbortController();
	try {
		const a = t.verify(only("QC-001"), leavingA.signal);
		await entered.promise;
		const ab = t.verify(only("QC-001", "QC-002"), leavingAB.signal);
		while ((await saved(criterion)).length < 1) await tick(5);
		leavingAB.abort();
		assert.deepEqual((await ab).counts, { verified: 1, cached: 0, failed: 0 });
		leavingA.abort();
		await a;
	} finally {
		held.resolve();
	}
	assert.deepEqual(
		asked.map((r) => r.segments.length),
		[1, 1],
		"接上的那一段没有再问",
	);
	assert.deepEqual(await t.idsIn("roster"), ["QC-002"]);
	const rest = await t.verify(only("QC-001", "QC-002"));
	assert.deepEqual(rest.counts, { verified: 1, cached: 1, failed: 0 });
});

test("条件甲已经有结论的人，照样在条件甲的提问里被遮掉：别人的部门写着他的名字也一样", async () => {
	await seed([
		{
			personId: "XM-1",
			name: "合成甲某",
			segments: [{ title: "项目", department: "合成乙某筹备组", months: 12 }],
		},
		{
			personId: "XM-2",
			name: "合成乙某",
			segments: [{ title: "项目", department: "项目二组", months: 12 }],
		},
	]);
	const [a, b] = ["与合成乙某共事过", "带过项目"];
	const t = await turnOf(judged("a", ["项目"], a), judged("b", ["项目"], b));
	const everyone = { mode: "people", personIds: ["XM-1", "XM-2"] } as const;
	const plan = await loadVerificationPlan(OWNER, t.turnId, everyone);
	assert.ok(plan?.ready);
	const known = plan.people.find((p) => p.personId === "XM-2");
	await saveVerdicts([
		{
			criterion: a,
			content: known?.claims[0]?.pending[0]?.content ?? "",
			...yes,
			verdict: "fit",
			quote: null,
		},
	]);
	const asked = answering(() => yes);
	const { counts } = await t.verify(everyone);
	assert.equal(counts.failed, 0);
	const first = asked.filter((r) => r.criterion.includes("共事"));
	assert.deepEqual(
		first.map((r) => r.segments.length),
		[1],
		"条件甲只剩一个人要问",
	);
	assert.doesNotMatch(JSON.stringify(asked), /合成甲某|合成乙某/);
	assert.match(JSON.stringify(asked), /筹备组/);
});

test("重试只问点名的那几个位置：其间被别处用掉结论又失效的人，不会跟着重读", async () => {
	const t = await turnOf(judged("qc", ["质检"], "精确重试"));
	const everyone = await t.idsIn("pool");
	const nameAt = (at: number) => `质检${Number(everyone[at]?.slice(3))}组`;
	const plan = await loadVerificationPlan(OWNER, t.turnId, { mode: "more" });
	assert.ok(plan?.ready && plan.window);
	const verdicts = plan.people.map(({ claims }) => ({
		criterion: "精确重试",
		content: claims[0]?.pending[0]?.content ?? "",
		...yes,
		verdict: "fit" as const,
		quote: null,
	}));
	// 最前的十人读完了，接着看从第十位起：中间 10 到 139 已有结论，只剩 140 到 149 要读，149 读不成。
	await saveVerdicts(verdicts.slice(0, 140));
	const { queueHash } = plan.window;
	const asked = answering((text) => (text.includes(nameAt(149)) ? null : yes));
	const more = await t.verify({ mode: "more", after: 10, queueHash });
	assert.equal(more.window?.picked[0], 140, "中间跳过的人不在挑中的位置里");
	assert.ok(more.window.picked.includes(149));
	assert.equal(more.counts.failed, 1);

	// 换了说法、换了经历都会让旧结论失效；这里直接去掉中间那些人的。
	const { criterionKey } = await import("#/capabilities/search/verdict");
	await db.execute(sql`delete from conclusion where kind = 'assess'
		and input_key in (${sql.join(
			verdicts
				.slice(0, 140)
				.map((v) => sql`${`${criterionKey(v.criterion)}:${v.content}`}`),
			sql`, `,
		)})`);
	asked.length = 0;
	const retried = await t.verify({
		mode: "retry",
		queueHash,
		positions: more.window.picked,
	});
	assert.deepEqual(retried.window?.picked, [149]);
	assert.ok(
		asked.every((r) => r.segments.length === 1) &&
			asked.every((r) => r.segments[0]?.text.includes(nameAt(149))),
	);
	assert.equal(retried.counts.failed, 1);
});

test("接着看从 150 起跳过 149 个已有结论的人、只挑中 299：他们的结论后来失效，重试 299 时也不会读到", () => {
	const queueOf = (unsettled: (at: number) => boolean) =>
		Array.from({ length: 301 }, (_, at) => ({
			personId: `P${at}`,
			unsettled: unsettled(at),
			standing: "confirmed",
		})) as unknown as Parameters<typeof selectFrom>[0];
	const before = queueOf((at) => at >= 299);
	const queueHash = queueHashOf(before);
	const more = selectFrom(before.slice(0, 300), {
		mode: "more",
		after: 150,
	});
	assert.deepEqual(more.picked, [299]);
	assert.equal(more.cursor, 300);
	const stale = queueOf((at) => at >= 150);
	const positions = more.picked;
	assert.deepEqual(selectFrom(stale, { mode: "retry", queueHash, positions }), {
		queueHash,
		cursor: 0,
		picked: [299],
	});
	assert.deepEqual(
		selectFrom(stale, { mode: "retry", queueHash, positions: [7, 299, 160] })
			.picked,
		[160, 299],
		"其间已经读完的不再读",
	);
});

const forced = (...personIds: string[]) =>
	({ mode: "people", personIds, force: true }) as const;

test("先点的重新核验还没轮到某个人时，后点的那次也排在它后面：旧的不会反过来盖住新的", async () => {
	const criterion = "先来后到";
	const t = await turnOf(judged("rd", ["研发"], criterion));
	process.env.LLM_VERIFY_CONCURRENCY = "1";
	const held = Promise.withResolvers<void>();
	const entered = Promise.withResolvers<void>();
	const order: string[] = [];
	restore = answerChat(async (_, prompt) => {
		const who = prompt.includes("职责3，") ? "甲" : "乙";
		const nth = order.filter((at) => at === who).length;
		order.push(who);
		if (who === "甲") {
			entered.resolve();
			await held.promise;
		}
		return {
			elements: [
				{ n: segmentNumber(prompt), ...yes, score: nth === 0 ? 75 : 100 },
			],
		};
	});
	try {
		const older = t.verify(forced("RD-3", "RD-4"));
		await entered.promise;
		const newer = t.verify(forced("RD-4"));
		await tick(60);
		assert.deepEqual(order, ["甲"], "后点的那次等着先点的");
		held.resolve();
		const both = await Promise.all([older, newer]);
		assert.deepEqual(
			both.map((r) => r.counts.verified),
			[2, 1],
		);
	} finally {
		held.resolve();
		delete process.env.LLM_VERIFY_CONCURRENCY;
	}
	assert.deepEqual(order, ["甲", "乙", "乙"]);
	const scores = new Map(
		(await t.list()).results.map((r) => [
			r.person.personId,
			r.verification.claims[0]?.score,
		]),
	);
	assert.equal(scores.get("RD-4"), 100, "作数的是后点的那次");
	assert.equal(scores.get("RD-3"), 75);
});

test("先点的那次取数再慢也占着前面的位置；取好了却不开始的，让出位置后别人照常进行", async () => {
	const criterion = "取数快慢";
	const t = await turnOf(judged("rd", ["研发"], criterion));
	let calls = 0;
	restore = answerChat((_, prompt) => ({
		elements: [{ n: segmentNumber(prompt), ...yes, score: 70 + 5 * ++calls }],
	}));
	const only = forced("RD-5");
	const open = () => openVerification(OWNER, t.turnId, only);
	// 先点的那次卡在取数上：它要的第一个数据库连接迟迟不来。
	const connected = Promise.withResolvers<void>();
	const connect = pool.connect;
	pool.connect = (async () => {
		pool.connect = connect;
		await connected.promise;
		return pool.connect();
	}) as unknown as typeof pool.connect;
	const older = open();
	const newer = await open();
	assert.ok(newer?.ready);
	const finishedFirst: string[] = [];
	const second = newer.run().then(() => finishedFirst.push("后点的"));
	await tick(40);
	assert.equal(calls, 0, "先点的还在取数，后点的不抢先");
	connected.resolve();
	const first = await older;
	assert.ok(first?.ready);
	await first.run().then(() => finishedFirst.push("先点的"));
	await second;
	assert.deepEqual(finishedFirst, ["先点的", "后点的"]);
	assert.equal((await saved(criterion))[0]?.score, 80);

	const dropped = await open();
	assert.ok(dropped?.ready);
	const next = t.verify(only);
	await tick(40);
	assert.equal(calls, 2);
	dropped.cancel();
	assert.equal((await next).counts.verified, 1);
	// 读不到这次搜索的、取数出错的，同样不占着位置。
	assert.equal(await openVerification("别的账号", t.turnId, only), null);
	await assert.rejects(
		t.verify(forced("RD-5", ...Array.from({ length: 25 }, (_, i) => `甲${i}`))),
		RangeError,
	);
	assert.equal((await t.verify(only)).counts.verified, 1);
});

test("必须项与加分项问的是同一件事：重新核验只问一次，去留与写下的结论是同一份", async () => {
	const criterion = "一问两用";
	const t = await turnOf(
		judged("must", ["研发"], criterion),
		judged("bonus", ["研发"], criterion, { mode: "boost" }),
	);
	for (const [answers, outcome] of [
		[[yes, no], "confirmed"],
		[[no, yes], "excluded"],
	] as const) {
		let calls = 0;
		restore = answerChat((_, prompt) => ({
			elements: [{ n: segmentNumber(prompt), ...answers[calls++ % 2] }],
		}));
		const seen: number[] = [];
		const counts = await verifyTurn(OWNER, t.turnId, forced("RD-6"), {
			onProgress: (p) =>
				seen.push(outcome === "confirmed" ? p.confirmed : p.excluded),
		});
		assert.equal(calls, 1, "同一判据、同一段经历只问一次");
		assert.deepEqual(counts, { verified: 1, cached: 0, failed: 0 });
		assert.deepEqual(seen, [0, 1]);
		assert.deepEqual(
			(await saved(criterion)).map((v) => v.verdict),
			[answers[0].verdict],
		);
		const row = (
			await t.list(outcome === "confirmed" ? "roster" : "excluded")
		).results.find((r) => r.person.personId === "RD-6");
		assert.deepEqual(
			row?.verification.claims.map((c) => c.status),
			[answers[0].verdict, answers[0].verdict],
		);
	}
});

test("两条加分项问的是同一件事：重新核验同时读它们也只问一次，两条用的都是写下的那份结论", async () => {
	const [must, bonus] = ["独立做过研发", "带过研发团队"];
	const t = await turnOf(
		judged("must", ["研发"], must),
		judged("b1", ["研发"], bonus, { mode: "boost" }),
		judged("b2", ["研发"], bonus, { mode: "boost" }),
	);
	const calls: string[] = [];
	restore = answerChat((_, prompt) => {
		const { criterion } = JSON.parse(prompt) as Prompted;
		// 问第二遍就换一个说法：真问了两遍，两条加分项与写下的结论就会对不上。
		const answer = calls.includes(criterion) ? no : yes;
		calls.push(criterion);
		return { elements: [{ n: segmentNumber(prompt), ...answer }] };
	});
	const { counts } = await t.verify(forced("RD-7"));
	assert.deepEqual(counts, { verified: 1, cached: 0, failed: 0 });
	assert.deepEqual(calls, [must, bonus]);
	assert.deepEqual(
		(await saved(bonus)).map((v) => v.verdict),
		["fit"],
	);
	const [row] = (await t.list()).results;
	assert.deepEqual(
		row?.verification.claims.map((c) => c.status),
		["fit", "fit", "fit"],
	);
});

test("一个请求被拒绝，其余全部停手：在途的断开、逐段重问的与重新核验排着队的都不再发", async () => {
	const t = await turnOf(judged("rd", ["研发"], "重读时被拒绝"));
	// 自动核验：合批答不上来、拆成逐段重问，其中一段被拒绝。
	const qc = await turnOf(judged("qc", ["质检"], "拆开后被拒绝"));
	const picked = Array.from(
		{ length: 24 },
		(_, i) => `QC-${String(i).padStart(3, "0")}`,
	);
	process.env.LLM_VERIFY_CONCURRENCY = "2";
	try {
		for (const status of [401, 403]) {
			let alone = 0;
			const asked: number[] = [];
			restore = answerChat((_, prompt) => {
				const { criterion, segments } = JSON.parse(prompt) as Prompted;
				// 上一轮被断开的请求可能这时才送到，不算这一轮发的。
				if (criterion !== "拆开后被拒绝") return new ModelFault(status);
				asked.push(segments.length);
				if (segments.length > 1) return { elements: [] };
				alone++;
				return new ModelFault(status);
			});
			const { counts } = await qc.verify({ mode: "people", personIds: picked });
			assert.deepEqual(counts, { verified: 0, cached: 0, failed: 24 });
			assert.ok(alone >= 1 && alone <= 2, `${status} 逐段又问了 ${alone} 次`);
			await tick(20);
			assert.equal(asked.filter((n) => n === 1).length, alone);

			// 重新核验：同时只读两个人，第一个就被拒绝，后面的人一次都不问。
			let calls = 0;
			restore = answerChat((_, prompt) => {
				if (prompt.includes("重读时被拒绝")) calls++;
				return new ModelFault(status);
			});
			const ids = Array.from({ length: 8 }, (_, i) => `RD-${i}`);
			const again = await t.verify(forced(...ids));
			assert.deepEqual(again.counts, { verified: 0, cached: 0, failed: 8 });
			assert.ok(calls <= 2, `${status} 重新核验发了 ${calls} 次`);
		}
	} finally {
		delete process.env.LLM_VERIFY_CONCURRENCY;
	}
});

test("被拒绝时别人卡着的请求当场断开，不等它自己超时；调用方自己走开的不算没读成", async () => {
	const t = await turnOf(judged("rd", ["研发"], "拒绝时断开在途"));
	const held = Promise.withResolvers<void>();
	const entered = Promise.withResolvers<void>();
	let calls = 0;
	restore = answerChat(async (_, prompt) => {
		if (++calls === 1) {
			entered.resolve();
			await held.promise;
			return { elements: [{ n: segmentNumber(prompt), ...yes }] };
		}
		await entered.promise;
		return new ModelFault(401);
	});
	const started = performance.now();
	try {
		const { counts } = await t.verify({ mode: "frontier" });
		assert.deepEqual(counts, { verified: 0, cached: 0, failed: 8 });
		assert.ok(performance.now() - started < 2_000);
		assert.ok(calls <= 4);
	} finally {
		held.resolve();
	}

	const stop = new AbortController();
	const waiting = Promise.withResolvers<void>();
	const asking = Promise.withResolvers<void>();
	answering(
		() => yes,
		() => {
			asking.resolve();
			return waiting.promise;
		},
	);
	try {
		const running = t.verify({ mode: "frontier" }, stop.signal);
		await asking.promise;
		stop.abort();
		assert.deepEqual((await running).counts, {
			verified: 0,
			cached: 0,
			failed: 0,
		});
	} finally {
		waiting.resolve();
	}
});

test("接上别人在途的结果带了己方人名时：另问出的干净理由会覆盖已落盘的旧理由", async () => {
	await seed([
		{
			personId: "BF-1",
			name: "合成丙某",
			segments: [{ title: "架构", department: "架构一组", months: 12 }],
		},
		{
			personId: "BF-2",
			name: "合成丁某",
			segments: [{ title: "架构", department: "架构二组", months: 12 }],
		},
	]);
	const criterion = "主导核心架构";
	const t = await turnOf(judged("arch", ["架构"], criterion));
	const holdA = Promise.withResolvers<void>();
	const enteredA = Promise.withResolvers<void>();
	const enteredB = Promise.withResolvers<void>();
	const holdRetry = Promise.withResolvers<void>();
	const enteredRetry = Promise.withResolvers<void>();
	let calls = 0;
	restore = answerChat(async (_, prompt) => {
		const { segments } = JSON.parse(prompt) as Prompted;
		if (segments.some((s) => s.text.includes("架构二组"))) {
			enteredB.resolve();
			return {
				elements: [
					{ n: segmentNumber(prompt), ...yes, reason: "本人负责架构二组" },
				],
			};
		}
		const at = ++calls;
		if (at === 1) {
			enteredA.resolve();
			await holdA.promise;
			// 请求 A 不认识合成丁某，理由原样落盘。
			return {
				elements: [
					{ n: segmentNumber(prompt), ...yes, reason: "与合成丁某共事架构" },
				],
			};
		}
		enteredRetry.resolve();
		await holdRetry.promise;
		return {
			elements: [
				{ n: segmentNumber(prompt), ...yes, reason: "本人独立负责架构" },
			],
		};
	});
	try {
		const first = t.verify({ mode: "people", personIds: ["BF-1"] });
		await enteredA.promise;
		const joined = t.verify({ mode: "people", personIds: ["BF-1", "BF-2"] });
		// 等 AB 真正接上 A 的在途请求（架构二组已单独发出）后再放行 A。
		await enteredB.promise;
		holdA.resolve();
		await first;
		await enteredRetry.promise;
		assert.ok(
			(await saved(criterion)).some((v) => v.reason.includes("合成丁某")),
		);
		holdRetry.resolve();
		assert.deepEqual((await joined).counts, {
			verified: 2,
			cached: 0,
			failed: 0,
		});
	} finally {
		holdA.resolve();
		holdRetry.resolve();
	}
	assert.equal(calls, 2, "AB 接上 A 的在途请求后只另问一次");
	const stored = await saved(criterion);
	assert.equal(stored.length, 2);
	assert.ok(stored.every((v) => !v.reason.includes("合成丁某")));
	const bf1 = (await t.list()).results.find(
		(r) => r.person.personId === "BF-1",
	);
	assert.equal(bf1?.verification.claims[0]?.reason, "本人独立负责架构");
});

test("等待干净理由期间完成了强制重核，迟到的普通核验保留重核结论", async () => {
	const criterion = "修复不盖强刷";
	const t = await turnOf(judged("arch", ["架构"], criterion));
	const holdA = Promise.withResolvers<void>();
	const enteredA = Promise.withResolvers<void>();
	const enteredB = Promise.withResolvers<void>();
	const holdRetry = Promise.withResolvers<void>();
	const enteredRetry = Promise.withResolvers<void>();
	let mode: "initial" | "force" = "initial";
	let calls = 0;
	restore = answerChat(async (_, prompt) => {
		const { segments } = JSON.parse(prompt) as Prompted;
		if (segments.some((s) => s.text.includes("架构二组"))) {
			enteredB.resolve();
			return {
				elements: [
					{ n: segmentNumber(prompt), ...yes, reason: "本人负责架构二组" },
				],
			};
		}
		if (mode === "force")
			return { elements: [{ n: segmentNumber(prompt), ...no }] };
		const at = ++calls;
		if (at === 1) {
			enteredA.resolve();
			await holdA.promise;
			return {
				elements: [
					{ n: segmentNumber(prompt), ...yes, reason: "与合成丁某共事架构" },
				],
			};
		}
		enteredRetry.resolve();
		await holdRetry.promise;
		return {
			elements: [
				{ n: segmentNumber(prompt), ...yes, reason: "本人独立负责架构" },
			],
		};
	});
	try {
		const first = t.verify({ mode: "people", personIds: ["BF-1"] });
		await enteredA.promise;
		const joined = t.verify({ mode: "people", personIds: ["BF-1", "BF-2"] });
		await enteredB.promise;
		holdA.resolve();
		await first;
		await enteredRetry.promise;
		// 在 AB 的脱敏另问落盘之前，用户对 BF-1 发起了强制重新核验并定为不符。
		mode = "force";
		assert.deepEqual((await t.verify(forced("BF-1"))).counts, {
			verified: 1,
			cached: 0,
			failed: 0,
		});
		holdRetry.resolve();
		await joined;
	} finally {
		holdA.resolve();
		holdRetry.resolve();
	}
	assert.deepEqual(await t.idsIn("excluded"), ["BF-1"]);
	assert.deepEqual(await t.idsIn("roster"), ["BF-2"]);
	const bf1 = (await t.list("excluded")).results.find(
		(r) => r.person.personId === "BF-1",
	);
	assert.equal(bf1?.verification.claims[0]?.status, "unfit");
	assert.equal(bf1?.verification.claims[0]?.reason, no.reason);
});

test("并发首写的理由需要脱敏时，普通核验不能改判、改分或挪用相反的理由", async () => {
	const criterion = "并发首写的脱敏范围";
	const t = await turnOf(judged("arch", ["架构"], criterion));
	const selection: Selection = { mode: "people", personIds: ["BF-1", "BF-2"] };
	const plan = await loadVerificationPlan(OWNER, t.turnId, selection);
	assert.ok(plan?.ready);
	const hold = Promise.withResolvers<void>();
	const entered = Promise.withResolvers<void>();
	answering(
		() => yes,
		() => {
			entered.resolve();
			return hold.promise;
		},
	);
	const running = t.verify(selection);
	try {
		await entered.promise;
		await saveVerdicts(
			plan.people.map((person) => {
				const content = person.claims[0]?.pending[0]?.content;
				assert.ok(content);
				return {
					criterion,
					content,
					quote: null,
					reason: "与合成丁某共事",
					...(person.personId === "BF-1"
						? { verdict: "unfit" as const, score: null }
						: { verdict: "fit" as const, score: 75 }),
				};
			}),
		);
	} finally {
		hold.resolve();
	}
	assert.deepEqual((await running).counts, {
		verified: 2,
		cached: 0,
		failed: 0,
	});
	assert.deepEqual(await t.idsIn("excluded"), ["BF-1"]);
	const stored = await saved(criterion);
	assert.deepEqual(
		stored.find((v) => v.verdict === "fit"),
		{ ...yes, score: 75, quote: null },
	);
	assert.deepEqual(
		stored.find((v) => v.verdict === "unfit"),
		{ ...no, score: null, quote: null, reason: null },
	);
});

test("同批第二人尚未返回，空闲并发位能接着读第一人的下一条约束", async () => {
	const t = await turnOf(
		judged("one", ["质检"], "验收入库"),
		judged("two", ["质检"], "验收出库"),
	);
	const hold = Promise.withResolvers<void>();
	const entered = Promise.withResolvers<void>();
	const groups: string[][] = [];
	restore = answerChat((_, prompt) => {
		const { segments, criterion } = JSON.parse(prompt) as Prompted;
		groups.push(segments.map((s) => s.text));
		const items = segments.map(({ n }) => ({ n, ...yes }));
		if (criterion === "验收出库") return { elements: items };
		async function* slow() {
			yield `{"elements":[${JSON.stringify(items[0])},{`;
			await hold.promise;
			yield `${JSON.stringify(items[1]).slice(1)}]}`;
		}
		return new AssessmentStream(slow());
	});
	const run = verifyTurn(
		OWNER,
		t.turnId,
		{ mode: "people", personIds: ["QC-001", "QC-002"] },
		{
			onProgress(p) {
				if (p.rosterChanged) entered.resolve();
			},
		},
	);
	const timeout = setTimeout(
		() => entered.reject(Error("同批后续输出阻塞首位人选")),
		3000,
	);
	try {
		await Promise.race([entered.promise, run]);
		assert.deepEqual(
			groups.map((g) => g.length),
			[2, 1],
		);
		assert.equal(groups[0]?.[0], groups[1]?.[0]);
		assert.equal((await t.list()).total, 1);
	} finally {
		clearTimeout(timeout);
		hold.resolve();
		await run;
	}
	assert.equal((await run)?.verified, 2);
});
