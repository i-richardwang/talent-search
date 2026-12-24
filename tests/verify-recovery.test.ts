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
const { verifyTurn } = await import("#/agents/search/verify");
const { saveVerdicts } = await import("#/capabilities/search/judged");
const { db, pool } = await import("#/platform/db");
const { sql } = await import("drizzle-orm");

type Selection = Parameters<typeof verifyTurn>[2];
type Prompted = {
	criterion: string;
	segments: { n: number; text: string }[];
};
const yes = { quote: null, verdict: "fit", score: 90, reason: "本人负责" };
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
	const list = async (view: "roster" | "pool" = "roster") => {
		const outcome = await execute(spec, turnId, {}, 500, view);
		assert.ok(outcome.order === "evidence");
		return outcome;
	};
	const idsIn = async (view: "roster" | "pool") =>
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
		assert.ok(windows.length <= 1, "游标只随第一次进度给出");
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

test("只补加分项不报新进名单", async () => {
	const t = await turnOf(
		judged("bonus", ["研发"], "附加研发经历", { mode: "boost" }),
	);
	answering(() => yes);
	const seen: VerifyProgress[] = [];
	await verifyTurn(
		OWNER,
		t.turnId,
		{ mode: "people", personIds: ["RD-1"] },
		{ onProgress: (p) => seen.push(p) },
	);
	assert.deepEqual(
		seen.map((p) => p.confirmed),
		[0, 1],
	);
	assert.ok(seen.every((p) => !p.rosterChanged));
});

test("一个人读不成不阻塞后续人选，到队尾才回头补他", async () => {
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
	assert.deepEqual(window, { queueHash, cursor: 150 });
	assert.ok((await t.list()).excluded > 0);
	asked.length = 0;
	const more = await t.verify({ mode: "more", after: 150, queueHash });
	assert.deepEqual(more.counts, { verified: 20, cached: 0, failed: 0 });
	assert.deepEqual(more.window, { queueHash, cursor: 170 });
	assert.ok(textsOf().every((text) => !text.includes(stuck)));

	asked.length = 0;
	broken = false;
	const back = await t.verify({ mode: "more", after: 170, queueHash });
	assert.deepEqual(back.counts, { verified: 1, cached: 0, failed: 0 });
	assert.ok(textsOf().every((text) => text.includes(stuck)));
	assert.deepEqual(await t.idsIn("pool"), queue, "先后始终不变");
	assert.equal((await t.list()).remaining, 0);
});

test("写入失败只记经历段数，未知结论不入名单，继续搜索可以补齐", async () => {
	const { observeAssessments } = await import(
		"#/agents/search/assessment-metrics"
	);
	const t = await turnOf(judged("rd", ["职责"], "结论写入失败"));
	const seen: object[] = [];
	answering(() => yes);
	await pool.query(`
		create function reject_write() returns trigger language plpgsql as
			$$ begin raise exception '合成写入异常'; end $$;
		create trigger reject_write before insert on conclusion
			for each row execute function reject_write()`);
	observeAssessments((counts) => seen.push(counts));
	try {
		const { counts } = await t.verify({ mode: "people", personIds: ["RD-0"] });
		assert.deepEqual(counts, { verified: 0, cached: 0, failed: 1 });
		assert.deepEqual(seen, [{ writeFailed: 1 }]);
		const outcome = await t.list();
		assert.equal(outcome.total, 0);
		assert.equal(outcome.excluded, 0);
	} finally {
		observeAssessments(null);
		await pool.query(
			"drop trigger reject_write on conclusion; drop function reject_write()",
		);
	}
	const next = await t.verify({ mode: "more" });
	assert.equal(next.counts.failed, 0);
	assert.ok((await t.idsIn("roster")).includes("RD-0"));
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

test("单并发与指定人选都按十二段合批", async () => {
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
	const t = await turnOf(judged("qc", ["质检"], "点名合批"));
	const personIds = (await t.idsIn("pool")).slice(0, 12);
	await t.verify({ mode: "people", personIds });
	assert.deepEqual(
		asked.map((batch) => batch.segments.length),
		[12],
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
	assert.equal((await t.list()).excluded, 1);
	const outcome = await t.list();
	assert.deepEqual([outcome.unread, outcome.remaining], [0, 0]);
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

test("前 150 人全部卡住时仍可推进到第 151 人，再折返补齐，单次不超预算", () => {
	const queue = Array.from({ length: 151 }, (_, i) => ({
		personId: String(i),
		unsettled: true,
	}));
	const first = selectFrom(queue, { mode: "frontier" });
	const { cursor, queueHash } = first.window;
	assert.equal(first.people.length, 150);
	assert.equal(cursor, 150);
	const next = selectFrom(queue, { mode: "more", queueHash, after: cursor });
	assert.deepEqual(next.people, queue.slice(150));
	assert.equal(next.window.cursor, 151);
	const back = selectFrom(queue, {
		mode: "more",
		queueHash,
		after: next.window.cursor,
	});
	assert.deepEqual(back.people, queue.slice(0, 150));
	assert.deepEqual(back.window, first.window);
});

test("自动只处理前 150 个位置，继续时跳过已完成的人，队列变化后从头看", () => {
	const queue = Array.from({ length: 300 }, (_, i) => ({
		personId: String(i),
		unsettled: i === 7 || i === 299,
	}));
	const queueHash = queueHashOf(queue);
	const first = selectFrom(queue, { mode: "frontier" });
	assert.deepEqual(first.people, [queue[7]]);
	assert.deepEqual(first.window, { queueHash, cursor: 150 });
	const selection = { mode: "more", queueHash, after: 150 } as const;
	const more = selectFrom(queue, selection);
	assert.deepEqual(more.people, [queue[299]]);
	assert.equal(more.window.cursor, 300);
	const changed = queue.slice(1);
	const moved = selectFrom(changed, selection);
	assert.deepEqual(moved.people, [queue[7], queue[299]]);
	assert.notEqual(moved.window.queueHash, queueHash);
});

test("必须项与加分项问的是同一件事：只问一次，去留与写下的结论是同一份", async () => {
	for (const [answers, outcome] of [
		[[yes, no], "confirmed"],
		[[no, yes], "excluded"],
	] as const) {
		const criterion = `一问两用${outcome}`;
		const t = await turnOf(
			judged("must", ["研发"], criterion),
			judged("bonus", ["研发"], criterion, { mode: "boost" }),
		);
		let calls = 0;
		restore = answerChat((_, prompt) => ({
			elements: [{ n: segmentNumber(prompt), ...answers[calls++ % 2] }],
		}));
		const seen: number[] = [];
		const counts = await verifyTurn(
			OWNER,
			t.turnId,
			{ mode: "people", personIds: ["RD-6"] },
			{
				onProgress: (p) =>
					seen.push(outcome === "confirmed" ? p.confirmed : p.excluded),
			},
		);
		assert.equal(calls, 1, "同一判据、同一段经历只问一次");
		assert.deepEqual(counts, { verified: 1, cached: 0, failed: 0 });
		assert.deepEqual(seen, [0, 1]);
		assert.deepEqual(
			(await saved(criterion)).map((v) => v.verdict),
			[answers[0].verdict],
		);
		const row = (await t.list("pool")).results.find(
			(r) => r.person.personId === "RD-6",
		);
		assert.deepEqual(
			row?.verification.claims.map((c) => c.status),
			[answers[0].verdict, answers[0].verdict],
		);
	}
});

test("两条加分项问的是同一件事：同时读它们也只问一次，两条用的都是写下的那份结论", async () => {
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
	const { counts } = await t.verify({ mode: "people", personIds: ["RD-7"] });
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

test("逐段补问中一旦被拒绝，排队的请求也不再发", async () => {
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
	assert.deepEqual(await t.idsIn("roster"), ["BF-2"]);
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
