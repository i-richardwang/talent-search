import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { UI_ORIGIN } from "#/kernel/audit";
import type { SearchFilters } from "#/kernel/search/params";
import type { QueryCondition, SearchSpec } from "#/kernel/search/query";
import {
	needsVerification,
	type VerifyStreamEvent,
} from "#/kernel/search/verification";
import { person } from "./conditions";
import { answerChat, judged, ORG, seed, setup } from "./fixture";

const teardown = await setup();
after(teardown);
const origin = "http://localhost:3100";
process.env.BETTER_AUTH_URL = origin;
process.env.BETTER_AUTH_SECRET =
	"synthetic-local-test-secret-for-search-verify";
const { manageAccount } = await import("#/capabilities/admin/accounts");
const { handleAuth } = await import("#/platform/auth/auth");
const { requireViewer } = await import("#/platform/auth/access");
const { handleSearchVerify } = await import("#/surfaces/http/search-verify");
const { createTurn, settleCompile, deleteSearch } = await import(
	"#/capabilities/search/turn-store"
);
const { loadVerificationPlan } = await import("#/capabilities/search/verify");
const { verifyPlan } = await import("#/agents/search/verify");
const { db, pool } = await import("#/platform/db");
const { criterionKey, verdictKeySql } = await import(
	"#/capabilities/search/verdict"
);
const { sql } = await import("drizzle-orm");

/** 这条判据已经落盘的核验结论：结论按「判据 + 经历内容」寻址，对着现有经历找回来。 */
async function savedVerdicts(criterion: string) {
	const key = sql`${criterionKey(criterion)}::text`;
	const { rows } = await db.execute<{
		output: { verdict: string; score: number | null };
	}>(sql`
		select distinct c.input_key, c.output from conclusion c
		join experience e on c.input_key = ${verdictKeySql(key)}
		where c.kind = 'assess'`);
	return rows.map((row) => row.output);
}
const { execute } = await import("#/capabilities/search/execute");
const { mergeVerification } = await import(
	"#/routes/s/$turnId/-lib/viewport-verify"
);
const MULTI = "VS-MULTI";
const ids = Array.from({ length: 15 }, (_, i) => `VS-${i}`);
const outside = "外部合成组织";
type Session = { id: string; cookie: string };
async function login(username: string, orgs: string[]) {
	const password = "Synthetic-test-42!";
	await manageAccount({
		action: "create",
		username,
		name: username,
		orgs,
		password,
	});
	const response = await handleAuth(
		new Request(`${origin}/api/auth/sign-in/username`, {
			method: "POST",
			headers: { "content-type": "application/json", origin },
			body: JSON.stringify({ username, password }),
		}),
	);
	assert.equal(response.status, 200);
	const cookie = response.headers
		.getSetCookie()
		.map((c) => c.split(";")[0])
		.join("; ");
	return { cookie, id: (await requireViewer(new Headers({ cookie }))).id };
}
let owner: Session;
let other: Session;
before(async () => {
	await seed([
		...ids.map((personId, i) => ({
			personId,
			name: `样例姓名${i}`,
			curLevel: i === 1 ? "P5" : "P7",
			org: i === 14 ? outside : ORG,
			segments: [
				{
					title: "研发",
					months: 12,
					description: `职责${i}，主导研发 样例姓名${i} ${personId} test@demo.invalid`,
				},
			],
		})),
		{
			personId: MULTI,
			name: "多段样例",
			segments: [
				{ title: "研发", months: 12, description: "多段甲，主导研发平台" },
				{
					kind: "external" as const,
					title: "研发",
					months: 24,
					description: "多段乙，参与研发支持",
				},
			],
		},
	]);
	owner = await login("verify.a", [ORG, outside]);
	other = await login("verify.b", [ORG]);
});
async function turnOf(actor: Session, conditions: QueryCondition[]) {
	const { turnId, compile } = await createTurn(
		actor.id,
		{
			kind: "sentence",
			text: "研发",
		},
		UI_ORIGIN,
	);
	assert.ok(compile);
	await settleCompile(compile, { spec: { conditions } }, []);
	return turnId;
}
const turn = (actor: Session, criterion: string) =>
	turnOf(actor, [judged("dev", ["研发"], criterion)]);
function post(
	turnId: string,
	personIds: string[],
	actor = owner,
	signal?: AbortSignal,
	from = origin,
	filters?: SearchFilters,
	force?: unknown,
) {
	return handleSearchVerify(
		new Request(`${origin}/api/search/verify`, {
			method: "POST",
			headers: {
				cookie: actor.cookie,
				origin: from,
				host: "localhost:3100",
				"content-type": "application/json",
			},
			signal,
			body: JSON.stringify({ turnId, personIds, filters, force }),
		}),
	);
}
const parse = (text: string): VerifyStreamEvent[] =>
	text
		.split("\n\n")
		.filter(Boolean)
		.map((frame) => JSON.parse(frame.slice(6)));
const success = {
	items: [
		{ n: 1, verdict: "fit", score: 95, quote: "主导研发", reason: "本人负责" },
	],
};
test("鉴权、来源、请求上限、归属和编译状态先于流", async () => {
	const { turnId } = await createTurn(
		owner.id,
		{
			kind: "sentence",
			text: "研发",
		},
		UI_ORIGIN,
	);
	assert.equal((await post(turnId, ids, { ...owner, cookie: "" })).status, 401);
	assert.equal(
		(await post(turnId, ids, owner, undefined, "https://other.invalid")).status,
		403,
	);
	assert.equal((await post(turnId, ids, other)).status, 404);
	assert.equal((await post("missing", ids)).status, 404);
	assert.equal((await post(turnId, ids)).status, 409);
	assert.equal((await post(turnId, [])).status, 400);
	assert.equal((await post(turnId, [...ids, ...ids])).status, 400);
	assert.equal((await post(turnId, ["甲".repeat(12000)])).status, 413);
});
test("理解进度的订阅：鉴权、来源和归属先于流；每条事件带序号，凭序号续读；停止经同一个地址", async () => {
	const { handleSearchCompile } = await import(
		"#/surfaces/http/search-compile"
	);
	const { launchCompile } = await import("#/agents/search/runner");
	const { loadThread } = await import("#/capabilities/search/turn-store");
	const call = (
		turnId: string,
		{
			cookie = owner.cookie,
			method = "GET",
			from = origin,
			afterSeq,
		}: {
			cookie?: string;
			method?: string;
			from?: string;
			afterSeq?: number;
		} = {},
	) =>
		handleSearchCompile(
			new Request(
				`${origin}/api/search/compile?turnId=${turnId}${afterSeq === undefined ? "" : `&afterSeq=${afterSeq}`}`,
				{ method, headers: { host: "localhost:3100", origin: from, cookie } },
			),
		);
	const frames = async (response: Response) =>
		(await response.text())
			.split("\n\n")
			.filter(Boolean)
			.map((frame) => {
				const [id, data] = frame.split("\n");
				assert.ok(id && data, frame);
				assert.match(id, /^id: \d+$/);
				assert.match(data, /^data: /);
				return [Number(id.slice(4)), JSON.parse(data.slice(6))] as const;
			});

	const { turnId, compile } = await createTurn(
		owner.id,
		{
			kind: "sentence",
			text: "研发",
		},
		UI_ORIGIN,
	);
	assert.ok(compile);
	assert.equal((await call(turnId, { cookie: "" })).status, 401);
	assert.equal(
		(await call(turnId, { from: "https://evil.invalid" })).status,
		403,
	);
	assert.equal((await call("")).status, 400);
	for (const method of ["GET", "DELETE"])
		assert.equal(
			(await call(turnId, { cookie: other.cookie, method })).status,
			404,
			"别人的搜索和不存在的一样",
		);

	const restore = answerChat(() => ({ items: [] }));
	try {
		const response = await call(turnId);
		assert.match(
			response.headers.get("content-type") ?? "",
			/text\/event-stream/,
		);
		const running = launchCompile(compile);
		const events = await frames(response);
		assert.equal(await running, true);
		const last = events.at(-1);
		assert.deepEqual(last?.[1], { type: "settled" });
		assert.deepEqual(
			events.map(([seq]) => seq),
			events.map((_, index) => index + 1),
			"序号从 1 起逐条递增",
		);
		assert.deepEqual(
			await frames(await call(turnId, { afterSeq: (last?.[0] ?? 0) - 1 })),
			[last],
		);
	} finally {
		restore();
	}

	const pending = await createTurn(
		owner.id,
		{
			kind: "sentence",
			text: "研发",
		},
		UI_ORIGIN,
	);
	assert.ok(pending.compile);
	const reading = frames(await call(pending.turnId));
	assert.deepEqual(
		await (await call(pending.turnId, { method: "DELETE" })).json(),
		{ stopped: true },
	);
	// 这次理解没有进程在跑（只登记了运行）：取消记在库里，由持有它的一方收尾；这里替它收尾。
	const { failCompile } = await import("#/capabilities/search/turn-store");
	await failCompile(pending.compile, "stopped");
	assert.deepEqual(
		(await reading).map(([, event]) => event),
		[{ type: "failed", fault: "stopped" }],
	);
	assert.equal(
		(await loadThread(owner.id, pending.turnId))?.at(-1)?.fault,
		"stopped",
	);
	await deleteSearch(owner.id, pending.turnId);
	await deleteSearch(owner.id, turnId);
});

test("事件流空闲时定时发一行注释保活，读的一方断开后不再订阅", async () => {
	const { runEventStream } = await import("#/surfaces/http/run-sse");
	const leaving = new AbortController();
	let unsubscribed = false;
	const response = runEventStream(
		new Request(`${origin}/api/search/compile`, { signal: leaving.signal }),
		(send, signal) =>
			new Promise<void>((resolve) => {
				send(1, { type: "step" });
				signal.addEventListener("abort", () => {
					unsubscribed = true;
					resolve();
				});
			}),
		{ keepaliveMs: 15 },
	);
	const reader = response.body?.getReader();
	assert.ok(reader);
	const decoder = new TextDecoder();
	let text = "";
	while ((text.match(/: ping\n\n/g) ?? []).length < 2) {
		const { value, done } = await reader.read();
		assert.equal(done, false);
		text += decoder.decode(value);
	}
	assert.ok(
		text.startsWith('id: 1\ndata: {"type":"step"}\n\n: ping\n\n'),
		text,
	);
	leaving.abort();
	assert.equal((await reader.read()).done, true);
	assert.equal(unsubscribed, true);

	const { eventStream } = await import("#/surfaces/http/event-stream");
	const broken = eventStream(
		new Request(`${origin}/api/search/verify`),
		async (send) => {
			send({ type: "person" });
			throw new Error("内含简历原文的上游报错");
		},
	);
	await assert.rejects(broken.text(), /^Error: 事件流中断$/);
});

test("缓存立即出流，逐人完成，不等待慢请求，跨账号复用始终服从 RLS", async () => {
	const criterion = "本人主导研发";
	const first = await turn(owner, criterion);
	const slow = Promise.withResolvers<void>();
	const entered = Promise.withResolvers<void>();
	let calls = 0;
	const prompts: string[] = [];
	const restore = answerChat(async (_, prompt) => {
		calls++;
		prompts.push(prompt);
		if (prompt.includes("职责2，")) {
			entered.resolve();
			await slow.promise;
		}
		return success;
	});
	try {
		const initial = parse(
			await (await post(first, ["VS-0", "VS-14", "VS-0"])).text(),
		);
		assert.deepEqual(initial.at(-1), {
			type: "done",
			verified: 2,
			cached: 0,
			failed: 0,
		});
		const stream = await post(first, ids.slice(0, 3));
		assert.match(
			stream.headers.get("content-type") ?? "",
			/text\/event-stream/,
		);
		const reader = stream.body?.getReader();
		assert.ok(reader);
		const next = async () =>
			parse(new TextDecoder().decode((await reader.read()).value))[0];
		const hit = await next();
		assert.ok(hit?.type === "person");
		assert.equal(hit.result.personId, "VS-0");
		assert.equal(hit.result.claims[0]?.quote, "主导研发");
		await entered.promise;
		const fast = await next();
		assert.ok(fast?.type === "person");
		assert.equal(fast.result.personId, "VS-1");
		slow.resolve();
		assert.equal((await next())?.type, "person");
		assert.deepEqual(await next(), {
			type: "done",
			verified: 2,
			cached: 1,
			failed: 0,
		});
		assert.ok((await reader.read()).done);
		await deleteSearch(owner.id, first);
		const second = await turn(other, criterion);
		const reused = parse(
			await (await post(second, ["VS-0", "VS-14"], other)).text(),
		);
		assert.equal(reused.length, 2);
		assert.deepEqual(reused.at(-1), {
			type: "done",
			verified: 0,
			cached: 1,
			failed: 0,
		});
		assert.doesNotMatch(JSON.stringify(reused), /VS-14/);
		assert.equal(calls, 4);
		assert.doesNotMatch(prompts.join(""), /VS-|样例姓名|demo.invalid/);
		const plan = await loadVerificationPlan(other.id, second, ["VS-0"]);
		assert.ok(plan?.ready);
		let emitted = false;
		const done = verifyPlan(plan, {
			onPerson: () => {
				emitted = true;
			},
		});
		assert.ok(emitted, "缓存命中必须同步投递");
		await done;
	} finally {
		slow.resolve();
		restore();
	}
});
test("单人超时不会影响另外十四人", async () => {
	const id = await turn(owner, "超时隔离");
	process.env.LLM_ASSESS_TIMEOUT_MS = "600";
	const blocked = Promise.withResolvers<void>();
	const restore = answerChat(async (_, prompt) => {
		if (prompt.includes("职责3，")) await blocked.promise;
		return success;
	});
	try {
		const frames = parse(await (await post(id, ids)).text());
		assert.deepEqual(frames.at(-1), {
			type: "done",
			verified: 14,
			cached: 0,
			failed: 1,
		});
		const failed = frames.find((f) => f.type === "person" && f.result.failed);
		assert.ok(failed?.type === "person");
		assert.equal(failed.result.personId, "VS-3");
		assert.equal(failed.result.status, "pending");
	} finally {
		blocked.resolve();
		restore();
		delete process.env.LLM_ASSESS_TIMEOUT_MS;
	}
});
test("排队等名额不算进时限：名额只有一个、总耗时远超单次时限，十五人照样都核验完", async () => {
	const id = await turn(owner, "排队不计时");
	process.env.LLM_ASSESS_TIMEOUT_MS = "100";
	process.env.LLM_ASSESS_CONCURRENCY = "1";
	const restore = answerChat(async () => {
		await new Promise((resolve) => setTimeout(resolve, 40));
		return success;
	});
	try {
		const frames = parse(await (await post(id, ids)).text());
		assert.deepEqual(frames.at(-1), {
			type: "done",
			verified: 15,
			cached: 0,
			failed: 0,
		});
	} finally {
		restore();
		delete process.env.LLM_ASSESS_TIMEOUT_MS;
		delete process.env.LLM_ASSESS_CONCURRENCY;
	}
});
test("断开连接取消在途核验，队列停止，未落盘", async () => {
	const criterion = "中断核验";
	const id = await turn(owner, criterion);
	const stop = new AbortController();
	const blocked = Promise.withResolvers<void>();
	const entered = Promise.withResolvers<void>();
	let calls = 0;
	const restore = answerChat(async () => {
		calls++;
		entered.resolve();
		await blocked.promise;
		return success;
	});
	try {
		const stream = await post(id, ids, owner, stop.signal);
		await entered.promise;
		stop.abort();
		assert.equal(await stream.text(), "");
		blocked.resolve();
		await new Promise((resolve) => setTimeout(resolve, 70));
		assert.ok(calls <= 8);
		assert.deepEqual(await savedVerdicts(criterion), []);
	} finally {
		blocked.resolve();
		restore();
	}
});

test("按同一套条件和沙箱谓词召回，多条件中有一个失败就不写入该人的任何新结论", async () => {
	const { turnId, compile } = await createTurn(
		owner.id,
		{
			kind: "sentence",
			text: "多条件",
		},
		UI_ORIGIN,
	);
	assert.ok(compile);
	const query = {
		conditions: [
			judged("one", ["研发"], "研发职责", {
				predicate: { kind: "compare", col: "months", op: ">=", value: 12 },
			}),
			judged("two", ["研发"], "岗位职责", { mode: "boost" }),
			judged("three", ["研发"], "短期岗位", {
				mode: "exclude",
				predicate: { kind: "compare", col: "months", op: "<", value: 12 },
			}),
			judged("four", ["研发"], "停用", { off: "user" }),
		],
	};
	await settleCompile(compile, { spec: query }, []);
	const load = async () => {
		const plan = await loadVerificationPlan(owner.id, turnId, ["VS-0"]);
		assert.ok(plan?.ready);
		assert.doesNotMatch(JSON.stringify(plan), /样例姓名|demo.invalid/);
		return plan.people[0]?.claims.map((c) => [c.conditionId, c.pending.length]);
	};
	const expected = [
		["one", 1],
		["two", 1],
		["three", 0],
	];
	assert.deepEqual(await load(), expected);
	const restore = answerChat((_, prompt) =>
		prompt.includes("岗位职责") ? { items: [] } : success,
	);
	try {
		const frames = parse(await (await post(turnId, ["VS-0"])).text());
		assert.deepEqual(frames.at(-1), {
			type: "done",
			verified: 0,
			cached: 0,
			failed: 1,
		});
		assert.deepEqual(await load(), expected);
	} finally {
		restore();
	}
});

test("全局缓存只补缺失证据，模型切换隔离版本，数据库拒绝越界分数和不符合项摘录", async () => {
	const { saveVerdicts } = await import("#/capabilities/search/judged");
	const { rubricVersion } = await import("#/capabilities/search/verdict");
	const criterion = "岗位研发核验";
	const id = await turn(owner, criterion);
	const load = async () => {
		const plan = await loadVerificationPlan(owner.id, id, ["VS-1"]);
		assert.ok(plan?.ready);
		return plan.people[0]?.claims[0];
	};
	const content = (await load())?.pending[0]?.content;
	assert.ok(content);
	const entry = {
		criterion,
		content,
		verdict: "fit" as const,
		score: null,
		quote: null,
		reason: "独立负责",
	};
	await saveVerdicts([entry]);
	const completed = { ...entry, score: 88, quote: "主导研发" };
	await saveVerdicts([completed, completed]);
	await saveVerdicts([{ ...completed, score: 99, quote: "研发" }]);
	assert.deepEqual((await load())?.segments[0]?.result, {
		verdict: "fit",
		score: 88,
		quote: "主导研发",
		reason: "独立负责",
	});
	const model = process.env.LLM_MODEL;
	assert.ok(model);
	try {
		process.env.LLM_MODEL = "synthetic-other";
		const { rubricFingerprint } = await import("#/capabilities/search/verdict");
		const { ASSESS_RUBRIC } = await import("#/kernel/search/verification");
		const fingerprint = rubricFingerprint(ASSESS_RUBRIC);
		assert.match(fingerprint, /^[0-9a-f]{8}$/);
		assert.equal(rubricVersion(), `assess-v3:${fingerprint}:synthetic-other`);
		assert.notEqual(rubricFingerprint(`${ASSESS_RUBRIC}。`), fingerprint);
		assert.equal((await load())?.pending.length, 1);
		for (const invalid of [
			{ ...completed, score: 101 },
			{ ...entry, verdict: "unfit" as const, quote: "主导研发" },
			{ ...entry, reason: "甲".repeat(121) },
		])
			await assert.rejects(
				saveVerdicts([invalid]),
				(error: unknown) =>
					(error as { cause?: { constraint?: string } }).cause?.constraint ===
					"conclusion_assess_valid",
			);
	} finally {
		process.env.LLM_MODEL = model;
	}
});

test("同一人被两个请求同时核验只调一次模型；别的实例抢先落盘时，迟到的核验返回已生效的结论", async () => {
	const { saveVerdicts } = await import("#/capabilities/search/judged");
	const criterion = "跨实例并行核验";
	const id = await turn(owner, criterion);
	const entered = Promise.withResolvers<void>();
	const resume = Promise.withResolvers<void>();
	let calls = 0;
	const restore = answerChat(async () => {
		calls++;
		entered.resolve();
		await resume.promise;
		return { items: [{ n: 1, verdict: "unfit" }] };
	});
	try {
		const slow = await post(id, ["VS-0"]);
		await entered.promise;
		const twin = await post(id, ["VS-0"]);
		const plan = await loadVerificationPlan(owner.id, id, ["VS-0"]);
		assert.ok(plan?.ready);
		const content = plan.people[0]?.claims[0]?.pending[0]?.content;
		assert.ok(content);
		await saveVerdicts([
			{
				criterion,
				content,
				verdict: "fit",
				score: 95,
				quote: "主导研发",
				reason: "本人负责",
			},
		]);
		resume.resolve();
		const late = parse(await slow.text());
		const joined = parse(await twin.text());
		assert.equal(calls, 1);
		assert.equal(late[0]?.type === "person" && late[0].result.status, "fit");
		assert.deepEqual(joined[0], late[0]);
	} finally {
		resume.resolve();
		restore();
	}
});

type Prompted = { segments: { n: number; text: string }[] };
/** 第一段符合、其余边界，摘录取自各段原文。 */
const graded = (prompt: string) => ({
	items: (JSON.parse(prompt) as Prompted).segments.map(({ n, text }) => ({
		n,
		verdict: n === 1 ? "fit" : "borderline",
		score: n === 1 ? 93 : 48,
		quote: text.includes("多段甲") ? "主导研发平台" : "参与研发支持",
		reason: n === 1 ? "本人主导" : "只是支持",
	})),
});
const byExperience = <T extends { conditionId: string; experienceId: number }>(
	list: readonly T[],
) =>
	list.toSorted(
		(a, b) =>
			a.conditionId.localeCompare(b.conditionId) ||
			a.experienceId - b.experienceId,
	);
async function listed(turnId: string, filters: SearchFilters = {}) {
	const plan = await pool.query<{ spec: SearchSpec }>(
		"select spec from search_turn where id=$1",
		[turnId],
	);
	const query = plan.rows[0]?.spec;
	assert.ok(query);
	const outcome = await execute(query, turnId, filters);
	assert.ok(outcome.order === "evidence");
	return outcome;
}

test("一个条件命中多段：流里逐段带回结论，合入名单后与重新检索的名单一致", async () => {
	const id = await turn(owner, "多段同构");
	const before = (await listed(id)).results.find(
		(r) => r.person.personId === MULTI,
	);
	assert.ok(before);
	assert.equal(before.evidence.length, 2);
	assert.ok(before.evidence.every((e) => e.verdict === null));
	const restore = answerChat((_, prompt) => graded(prompt));
	try {
		const [event] = parse(await (await post(id, [MULTI])).text());
		assert.ok(event?.type === "person");
		assert.equal(event.segments.length, 2);
		assert.deepEqual(
			byExperience(event.segments).map((s) => s.result.verdict),
			["fit", "borderline"],
		);
		const streamed = mergeVerification(before, {
			verification: event.result,
			segments: event.segments,
		});
		assert.ok(
			streamed.evidence.every((e) => e.verdict && e.quote && e.reason),
			"每一段都带结论、摘录与理由，而不只是代表段",
		);
		const refreshed = (await listed(id)).results.find(
			(r) => r.person.personId === MULTI,
		);
		assert.ok(refreshed);
		assert.deepEqual(streamed.verification, refreshed.verification);
		assert.deepEqual(
			byExperience(streamed.evidence),
			byExperience(refreshed.evidence),
		);
		const [cached] = parse(await (await post(id, [MULTI])).text());
		assert.deepEqual(cached, event, "全缓存再请求，逐段结论原样带回");
	} finally {
		restore();
	}
});

test("筛选口径与名单一致：筛掉的段不送去核验，筛掉的人不触发核验", async () => {
	const id = await turn(owner, "筛选口径");
	const filters = { kind: "external" } satisfies SearchFilters;
	const shown = await listed(id, filters);
	assert.deepEqual(
		shown.results.map((r) => r.person.personId),
		[MULTI],
	);
	const prompts: string[] = [];
	const restore = answerChat((_, prompt) => {
		prompts.push(prompt);
		return graded(prompt);
	});
	try {
		const frames = parse(
			await (
				await post(id, ["VS-0", MULTI], owner, undefined, origin, filters)
			).text(),
		);
		assert.deepEqual(frames.at(-1), {
			type: "done",
			verified: 1,
			cached: 0,
			failed: 0,
		});
		assert.equal(frames.length, 2, "被筛掉的 VS-0 没有回执");
		assert.equal(prompts.length, 1);
		assert.match(prompts[0] ?? "", /多段乙/);
		assert.doesNotMatch(prompts[0] ?? "", /多段甲|职责0/);
		const [event] = frames;
		assert.ok(event?.type === "person");
		assert.equal(event.segments.length, 1);
		const refreshed = (await listed(id, filters)).results[0];
		assert.deepEqual(event.result, refreshed?.verification);
		assert.equal(
			(await listed(id)).results.find((r) => r.person.personId === MULTI)
				?.verification.status,
			"fit",
			"不筛选时另一段仍待核验，但已有一段符合",
		);
		const unfiltered = await loadVerificationPlan(owner.id, id, [MULTI]);
		assert.ok(unfiltered?.ready);
		assert.equal(unfiltered.people[0]?.claims[0]?.pending.length, 1);
	} finally {
		restore();
	}
});

test("不在这次搜索名单上的人不核验：没过确定的条件、被排除、范围外或编号不存在", async () => {
	const id = await turnOf(owner, [
		judged("dev", ["研发"], "只核验名单上的人"),
		{
			id: "no-external",
			label: "有外部经历",
			mode: "exclude",
			from: "experience",
			predicate: { kind: "compare", col: "kind", op: "=", value: "external" },
		},
		person("level", "P7"),
	]);
	assert.ok(
		!(await listed(id)).results.some((r) =>
			[MULTI, "VS-1"].includes(r.person.personId),
		),
	);
	let calls = 0;
	const restore = answerChat((_, prompt) => {
		calls++;
		return graded(prompt);
	});
	try {
		const frames = parse(
			await (await post(id, ["VS-0", "VS-1", MULTI, "nobody"])).text(),
		);
		assert.deepEqual(
			frames.map((f) => (f.type === "person" ? f.result.personId : f)),
			["VS-0", { type: "done", verified: 1, cached: 0, failed: 0 }],
		);
		assert.equal(calls, 1);
		const foreign = parse(
			await (await post(id, ["VS-14", MULTI], other)).text(),
		);
		assert.equal(foreign.length, 0, "别人的搜索读不到");
	} finally {
		restore();
	}
});

test("加分核验失败保留必须条件已决的符合与不符", async () => {
	const { turnId, compile } = await createTurn(
		owner.id,
		{
			kind: "sentence",
			text: "已决状态",
		},
		UI_ORIGIN,
	);
	assert.ok(compile);
	const required = "研发已决";
	await settleCompile(
		compile,
		{
			spec: {
				conditions: [
					judged("must", ["研发"], required),
					judged("bonus", ["研发"], "附加研发", { mode: "boost" }),
				],
			},
		},
		[],
	);
	const { saveVerdicts } = await import("#/capabilities/search/judged");
	const plan = await loadVerificationPlan(owner.id, turnId, ["VS-0", "VS-1"]);
	assert.ok(plan?.ready);
	for (const p of plan.people) {
		const content = p.claims[0]?.pending[0]?.content;
		assert.ok(content);
		const fit = p.personId === "VS-0";
		await saveVerdicts([
			{
				content,
				criterion: required,
				verdict: fit ? "fit" : "unfit",
				score: fit ? 97 : null,
				quote: null,
				reason: null,
			},
		]);
	}
	const restore = answerChat(() => ({ items: [] }));
	try {
		const frames = parse(await (await post(turnId, ["VS-0", "VS-1"])).text());
		assert.equal(frames.length, 3);
		for (const frame of frames)
			if (frame.type === "person") {
				assert.ok(frame.result.failed);
				assert.equal(
					frame.result.status,
					frame.result.personId === "VS-0" ? "fit" : "unfit",
				);
			}
	} finally {
		restore();
	}
});

test("已有边界结论、另一段还没核验：先按已知结论展示，核验只读剩下那段并得出最终结论", async () => {
	const { saveVerdicts } = await import("#/capabilities/search/judged");
	for (const mode of ["must", "exclude"] as const) {
		const criterion = `边界未完-${mode}`;
		const id = await turnOf(owner, [
			judged("dev", ["研发"], criterion, { mode }),
		]);
		const person = async () => {
			const row = (await listed(id)).results.find(
				(r) => r.person.personId === MULTI,
			);
			assert.ok(row);
			return row.verification;
		};
		const plan = await loadVerificationPlan(owner.id, id, [MULTI]);
		assert.ok(plan?.ready);
		const pending = plan.people[0]?.claims[0]?.pending ?? [];
		assert.equal(pending.length, 2);
		const read = pending.find((s) => s.segmentText.includes("多段甲"));
		assert.ok(read);
		await saveVerdicts([
			{
				content: read.content,
				criterion,
				verdict: "borderline",
				score: 40,
				quote: null,
				reason: "职责边界不清",
			},
		]);
		const known = await person();
		assert.equal(known.status, "borderline");
		assert.equal(known.claims[0]?.complete, false);
		assert.ok(needsVerification(known), "边界不是终点，还有一段没读");

		const prompts: string[] = [];
		const restore = answerChat((_, prompt) => {
			prompts.push(prompt);
			return success;
		});
		try {
			const [event] = parse(await (await post(id, [MULTI])).text());
			assert.ok(event?.type === "person");
			assert.equal(prompts.length, 1);
			assert.match(prompts[0] ?? "", /多段乙/);
			assert.doesNotMatch(prompts[0] ?? "", /多段甲/);
			assert.equal(event.segments.length, 2);
			assert.equal(event.result.claims[0]?.status, "fit");
			assert.equal(event.result.claims[0]?.complete, true);
			assert.equal(event.result.status, mode === "must" ? "fit" : "unfit");
			assert.ok(!needsVerification(event.result));
			assert.deepEqual(await person(), event.result);
		} finally {
			restore();
		}
	}
});

test("重新核验：已有结论的人整个重读，新结论覆盖缓存，之后的名单与核验都以新结论为准", async () => {
	const criterion = "重新核验";
	const id = await turn(owner, criterion);
	let calls = 0;
	let answer: unknown = success;
	const restore = answerChat(() => {
		calls++;
		return answer;
	});
	const saved = () => savedVerdicts(criterion);
	const verify = async (force?: unknown) => {
		const [event] = parse(
			await (
				await post(id, ["VS-2"], owner, undefined, origin, undefined, force)
			).text(),
		);
		assert.ok(event?.type === "person");
		return event;
	};
	try {
		assert.equal((await verify()).result.status, "fit");
		assert.equal((await verify()).result.status, "fit");
		assert.equal(calls, 1, "没要求重新核验时直接用缓存");
		assert.equal(
			(await post(id, ["VS-2"], owner, undefined, origin, undefined, "yes"))
				.status,
			400,
		);

		answer = {
			items: [{ n: 1, verdict: "unfit", reason: "只是挂名，没有实际负责" }],
		};
		const again = await verify(true);
		assert.equal(calls, 2);
		assert.equal(again.result.status, "unfit");
		assert.deepEqual(again.segments[0]?.result, {
			verdict: "unfit",
			score: null,
			quote: null,
			reason: "只是挂名，没有实际负责",
		});
		assert.deepEqual(await saved(), [
			{
				verdict: "unfit",
				score: null,
				quote: null,
				reason: "只是挂名，没有实际负责",
			},
		]);
		assert.equal((await verify()).result.status, "unfit");
		assert.equal(calls, 2, "覆盖后的结论就是新的缓存");
		const row = (await listed(id)).results.find(
			(r) => r.person.personId === "VS-2",
		);
		assert.equal(row?.verification.status, "unfit");

		// 重新核验失败时旧结论原样保留，只标记这次没成功。
		answer = { items: [] };
		const failed = await verify(true);
		assert.ok(failed.result.failed);
		assert.equal(failed.result.status, "unfit");
		assert.equal((await saved())[0]?.verdict, "unfit");
	} finally {
		restore();
	}
});
