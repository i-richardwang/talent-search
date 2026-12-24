import assert from "node:assert/strict";
import { after, before, mock, test } from "node:test";
import { UI_ORIGIN } from "#/kernel/audit";
import type { SearchFilters } from "#/kernel/search/params";
import type { QueryCondition, SearchSpec } from "#/kernel/search/query";
import {
	needsVerification,
	VERIFY_FRONTIER,
	VERIFY_PEOPLE_MAX,
	type VerifyStreamEvent,
} from "#/kernel/search/verification";
import { RESULT_MAX } from "#/kernel/search/weights";
import { readEvents } from "#/routes/-lib/read-events";
import { person } from "./conditions";
import {
	AssessmentStream,
	answerChat,
	judged,
	ORG,
	seed,
	segmentNumber,
	setup,
} from "./fixture";
import { listing } from "./listing";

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
const { openVerification, verifyTurn } = await import("#/agents/search/verify");
const { db, pool } = await import("#/platform/db");
const { verdictKeySql } = await import("#/capabilities/search/verdict");
const { sql } = await import("drizzle-orm");

/** 这条判据已经落盘的核验结论：结论按「判据 + 经历内容」寻址，对着现有经历找回来。 */
async function savedVerdicts(criterion: string) {
	const { rows } = await db.execute<{
		output: { verdict: string; score: number | null };
	}>(sql`
		select distinct c.input_key, c.output from conclusion c
		join experience e on c.input_key = ${verdictKeySql(criterion)}
		where c.kind = 'assess'`);
	return rows.map((row) => row.output);
}
const { execute } = listing(await import("#/capabilities/search/execute"));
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
type Ask = {
	mode?: unknown;
	personIds?: string[];
	filters?: SearchFilters;
	force?: unknown;
	after?: unknown;
	positions?: unknown;
	queueHash?: unknown;
};
function post(
	turnId: string,
	ask: Ask = { mode: "frontier" },
	{
		actor = owner,
		signal,
		from = origin,
	}: { actor?: Session; signal?: AbortSignal; from?: string } = {},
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
			body: JSON.stringify({ turnId, ...ask }),
		}),
	);
}
const people = (...personIds: string[]): Ask => ({ mode: "people", personIds });
const parse = (text: string): VerifyStreamEvent[] =>
	text
		.split("\n\n")
		.filter(Boolean)
		.map((frame) => JSON.parse(frame.slice(6)));
const verified = async (...args: Parameters<typeof post>) =>
	reported(await post(...args));
async function reported(response: Response) {
	assert.equal(response.status, 200);
	const events = parse(await response.text());
	const done = events.at(-1);
	assert.ok(done?.type === "done");
	const { type: _, ...counts } = done;
	const progress = events.flatMap((e) => (e.type === "progress" ? [e] : []));
	assert.equal(progress.length, events.length - 1);
	return { counts, progress };
}
type Prompted = { segments: { n: number; text: string }[] };
/** 逐段作答；答 null 时整次请求都不成。 */
const each =
	(answer: (text: string) => object | null) => (_: string, prompt: string) => {
		const items = (JSON.parse(prompt) as Prompted).segments.map(
			({ n, text }) => {
				const item = answer(text);
				return item && { n, ...item };
			},
		);
		return { elements: items.includes(null) ? [] : items };
	};
const yes = {
	verdict: "fit",
	score: 95,
	quote: "主导研发",
	reason: "本人负责",
};
const no = {
	score: null,
	quote: null,
	verdict: "unfit",
	reason: "只是挂名，没有实际负责",
};
const success = (prompt: string) => ({
	elements: [{ n: segmentNumber(prompt), ...yes }],
});
test("鉴权、来源、请求上限、归属和编译状态先于流", async () => {
	const { turnId } = await createTurn(
		owner.id,
		{
			kind: "sentence",
			text: "研发",
		},
		UI_ORIGIN,
	);
	const status = async (...args: Parameters<typeof post>) =>
		(await post(...args)).status;
	const signedOut = { ...owner, cookie: "" };
	assert.equal(await status(turnId, {}, { actor: signedOut }), 401);
	assert.equal(
		await status(turnId, {}, { from: "https://other.invalid" }),
		403,
	);
	assert.equal(
		await status(turnId, { mode: "frontier" }, { actor: other }),
		404,
	);
	assert.equal(await status("missing"), 404);
	for (const ask of [{ mode: "frontier" }, { mode: "more" }, people("A")])
		assert.equal(await status(turnId, ask), 409);
	const tooMany = Array.from({ length: VERIFY_PEOPLE_MAX + 1 }, (_, i) =>
		String(i),
	);
	for (const bad of [
		{},
		{ mode: "everyone" },
		{ mode: "people" },
		people(),
		people(...tooMany),
		{ ...people("A"), force: "yes" },
		{ mode: "more", after: -1 },
		{ mode: "more", queueHash: "" },
		{ mode: "retry" },
		{ mode: "retry", positions: [0] },
		...[
			undefined,
			[],
			[-1],
			[0.5],
			["0"],
			[3, 3],
			Array.from({ length: VERIFY_FRONTIER + 1 }, (_, i) => i),
		].map((positions) => ({ mode: "retry", queueHash: "甲", positions })),
	])
		assert.equal(await status(turnId, bad), 400, JSON.stringify(bad));
	assert.equal(
		await status(turnId, {
			mode: "retry",
			queueHash: "甲",
			positions: Array.from({ length: VERIFY_FRONTIER }, (_, i) => i),
		}),
		409,
		"一批正好这么多人",
	);
	assert.equal(await status(turnId, people("甲".repeat(12000))), 413);
});
test("多出不认识的字段一律拒收：漏写 mode 的重新核验不会变成自动核验，一次模型都不调", async () => {
	const id = await turn(owner, "漏写方式");
	let calls = 0;
	const restore = answerChat((system, prompt) => {
		calls++;
		return each(() => yes)(system, prompt);
	});
	try {
		for (const bad of [
			{},
			{ personIds: ["VS-0"], force: true },
			{ personIds: ["VS-0"] },
			{ mode: "frontier", personIds: ["VS-0"], force: true },
			{ mode: "frontier", after: 0 },
			{ mode: "more", force: true },
			{ mode: "retry", positions: [0], queueHash: "甲", start: 0, end: 1 },
			{ ...people("VS-0"), queueHash: "甲" },
		])
			assert.equal((await post(id, bad)).status, 400, JSON.stringify(bad));
		assert.equal(calls, 0);
	} finally {
		restore();
	}
});
test("还没开通 AI 服务时当场说明，不开流；条件本身执行不了时给出原因，不当成服务故障", async () => {
	const id = await turn(owner, "开通之前");
	const url = process.env.LLM_BASE_URL;
	delete process.env.LLM_BASE_URL;
	try {
		const closed = await post(id);
		assert.equal(closed.status, 503);
		assert.equal(await closed.text(), "AI 服务还没有开通");
	} finally {
		process.env.LLM_BASE_URL = url;
	}
	const broken = await turnOf(owner, [judged("dev", ["研发("], "写坏的正则")]);
	const refused = await post(broken);
	assert.equal(refused.status, 422);
	assert.ok((await refused.text()).length > 0);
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

	const restore = answerChat(() => ({ elements: [] }));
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
			send({ type: "progress" });
			throw new Error("内含简历原文的上游报错");
		},
	);
	const { mock: logged } = mock.method(console, "error", () => {});
	try {
		await assert.rejects(broken.text(), /^Error: 事件流中断$/);
		assert.equal(logged.callCount(), 1, "没人接的报错要留下记录");
		const line = JSON.stringify(logged.calls[0]?.arguments);
		assert.match(line, /事件流异常.*"name":"Error".*search-verify\.test/);
		assert.doesNotMatch(line, /简历原文/);

		logged.resetCalls();
		const gone = new AbortController();
		const left = eventStream(
			new Request(`${origin}/api/search/verify`, { signal: gone.signal }),
			(_send, signal) =>
				new Promise((_resolve, reject) =>
					signal.addEventListener("abort", () => reject(signal.reason)),
				),
		);
		gone.abort();
		assert.equal(await left.text(), "");
		assert.equal(logged.callCount(), 0, "人走了引起的中止不算异常");
	} finally {
		logged.restore();
	}
});

test("思考开关一变，结论的版本跟着变：开着思考得出的结论不当成关掉的用", async () => {
	const { rubricVersion } = await import("#/capabilities/search/verdict");
	const versions = new Set([rubricVersion()]);
	try {
		for (const setting of ["true", "false"]) {
			process.env.LLM_ENABLE_THINKING = setting;
			versions.add(rubricVersion());
		}
	} finally {
		delete process.env.LLM_ENABLE_THINKING;
	}
	assert.deepEqual(
		[...versions].map((version) => version.split(":").at(-1)),
		["default", "on", "off"],
	);
});

test("流里只报人数和入榜提示；已有结论直接算完成，跨账号复用始终服从 RLS", async () => {
	const criterion = "本人主导研发";
	const first = await turn(owner, criterion);
	const prompts: string[] = [];
	const restore = answerChat((_, prompt) => {
		prompts.push(prompt);
		return success(prompt);
	});
	try {
		const response = await post(first, people("VS-0", "VS-14", "VS-0"));
		assert.match(response.headers.get("server-timing") ?? "", /^plan;dur=\d+$/);
		const initial = await reported(response);
		assert.deepEqual(initial, {
			counts: { verified: 2, cached: 0, failed: 0 },
			progress: [
				{
					type: "progress",
					done: 0,
					total: 2,
					confirmed: 0,
					excluded: 0,
					failed: 0,
				},
				...[1, 2].map((done) => ({
					type: "progress",
					rosterChanged: true,
					done,
					total: 2,
					confirmed: done,
					excluded: 0,
					failed: 0,
				})),
			],
		});
		const partly = await verified(first, people(...ids.slice(0, 3)));
		assert.deepEqual(partly.counts, { verified: 2, cached: 1, failed: 0 });
		assert.deepEqual(
			partly.progress.map((p) => [p.done, p.total]),
			[
				[1, 3],
				[2, 3],
				[3, 3],
			],
		);
		await deleteSearch(owner.id, first);
		const second = await turn(other, criterion);
		const reused = await verified(second, people("VS-0", "VS-14"), {
			actor: other,
		});
		assert.deepEqual(reused.counts, { verified: 0, cached: 1, failed: 0 });
		assert.equal(reused.progress[0]?.total, 1, "看不到的人不计数");
		assert.equal(prompts.length, 4);
		assert.doesNotMatch(prompts.join(""), /VS-|样例姓名|demo.invalid/);
	} finally {
		restore();
	}
});

test("名单只列确认留下的人：核验前空着报进度，核验后不符的归入另一份列表，分页与总数各算各的", async () => {
	const id = await turn(owner, "三分名单");
	const before = await listed(id);
	assert.equal(before.total, 0);
	assert.deepEqual(before.results, []);
	assert.equal(before.empty, null, "还在核验不算没有结果");
	assert.deepEqual(
		[before.excluded, before.unread, before.frontier, before.frontierUnread],
		[0, 16, 16, 16],
	);
	const restore = answerChat(
		each((text) => {
			const n = Number(/职责(\d+)，/.exec(text)?.[1] ?? 0);
			return n % 2 ? no : { ...yes, score: 75 + n };
		}),
	);
	try {
		const { counts, progress } = await verified(id);
		assert.deepEqual(counts, { verified: 16, cached: 0, failed: 0 });
		assert.deepEqual(
			progress.map((p) => p.done),
			Array.from({ length: 17 }, (_, i) => i),
			"每读完一个人报一次",
		);
		for (const p of progress)
			assert.equal(p.done, p.confirmed + p.excluded + p.failed);
		const after = await listed(id);
		assert.equal(after.total, 9);
		assert.equal(after.results.length, 9);
		assert.deepEqual(
			[after.excluded, after.unread, after.frontierUnread],
			[7, 0, 0],
		);
		assert.ok(after.results.every((r) => r.verification.status === "fit"));
		const excluded = await listed(id, {}, "excluded");
		assert.equal(excluded.total, 9, "总数与分面仍是名单的");
		assert.deepEqual(excluded.facets, after.facets);
		assert.equal(excluded.results.length, 7);
		assert.ok(
			excluded.results.every(
				(r) =>
					r.verification.status === "unfit" &&
					r.verification.claims[0]?.reason === no.reason,
			),
		);
		const page = await listed(id, {}, "excluded", 3);
		assert.deepEqual(
			page.results.map((r) => r.person.personId),
			excluded.results.slice(0, 3).map((r) => r.person.personId),
		);
		const again = await verified(id);
		assert.deepEqual(again.counts, { verified: 0, cached: 16, failed: 0 });
		assert.equal(again.progress.length, 1);
	} finally {
		restore();
	}
});

test("一人超时不影响其他人；没读完的人留在未读里，重试只补读他", async () => {
	const id = await turn(owner, "超时隔离");
	process.env.LLM_ASSESS_TIMEOUT_MS = "400";
	const blocked = Promise.withResolvers<void>();
	let stuck = true;
	const prompts: string[] = [];
	const answer = each(() => yes);
	const restore = answerChat(async (system, prompt) => {
		prompts.push(prompt);
		if (stuck && prompt.includes("职责3，")) await blocked.promise;
		return answer(system, prompt);
	});
	try {
		const { counts, progress } = await verified(id);
		assert.deepEqual(counts, { verified: 15, cached: 0, failed: 1 });
		assert.equal(progress.at(-1)?.failed, 1);
		const partial = await listed(id);
		assert.equal(partial.total, 15);
		assert.deepEqual([partial.unread, partial.frontierUnread], [1, 1]);
		stuck = false;
		prompts.length = 0;
		assert.deepEqual((await verified(id)).counts, {
			verified: 1,
			cached: 15,
			failed: 0,
		});
		assert.equal(prompts.length, 1);
		assert.match(prompts[0] ?? "", /职责3，/);
	} finally {
		blocked.resolve();
		restore();
		delete process.env.LLM_ASSESS_TIMEOUT_MS;
	}
});

test("排队等名额不算进时限：名额只有一个、总耗时远超单次时限，照样都核验完", async () => {
	const id = await turn(owner, "排队不计时");
	process.env.LLM_ASSESS_TIMEOUT_MS = "100";
	process.env.LLM_ASSESS_CONCURRENCY = "1";
	const restore = answerChat(async (_, prompt) => {
		await new Promise((resolve) => setTimeout(resolve, 40));
		return success(prompt);
	});
	try {
		assert.deepEqual((await verified(id, people(...ids))).counts, {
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

test("一次核验同时发出的请求不超过设定", async () => {
	const id = await turn(owner, "并发上限");
	process.env.LLM_VERIFY_CONCURRENCY = "2";
	let running = 0;
	let peak = 0;
	const restore = answerChat(async (_, prompt) => {
		peak = Math.max(peak, ++running);
		await new Promise((resolve) => setTimeout(resolve, 10));
		running--;
		return success(prompt);
	});
	try {
		await verified(id, people(...ids.slice(0, 8)));
		assert.equal(peak, 2);
	} finally {
		restore();
		delete process.env.LLM_VERIFY_CONCURRENCY;
	}
});

test("断开连接取消在途核验，不再发新请求；前面已读完的结论留着，下次接着往后读", async () => {
	const criterion = "中断核验";
	const id = await turn(owner, criterion);
	const stop = new AbortController();
	const blocked = Promise.withResolvers<void>();
	const entered = Promise.withResolvers<void>();
	let calls = 0;
	const restore = answerChat(async (_, prompt) => {
		if (++calls > 8) {
			if (calls === 12) entered.resolve();
			await blocked.promise;
		}
		return success(prompt);
	});
	try {
		const stream = await post(id, people(...ids), { signal: stop.signal });
		await entered.promise;
		stop.abort();
		assert.ok(
			parse(await stream.text()).every((event) => event.type === "progress"),
		);
		blocked.resolve();
		await new Promise((resolve) => setTimeout(resolve, 70));
		assert.equal(calls, 12, "在途的四个之外不再发新请求");
		assert.equal((await savedVerdicts(criterion)).length, 8);
		assert.equal((await listed(id)).total, 8);
		const rest = await verified(id, people(...ids));
		assert.equal(rest.counts.cached, 8);
		assert.equal((await listed(id)).total, 15);
	} finally {
		blocked.resolve();
		restore();
	}
});

test("按同一套条件和沙箱谓词召回；一条条件没读成，读成的那条照样留下", async () => {
	const id = await turnOf(owner, [
		judged("one", ["研发"], "研发职责", {
			predicate: { kind: "compare", col: "months", op: ">=", value: 12 },
		}),
		judged("two", ["研发"], "岗位职责", { mode: "boost" }),
		judged("three", ["研发"], "短期岗位", {
			mode: "exclude",
			predicate: { kind: "compare", col: "months", op: "<", value: 12 },
		}),
		judged("four", ["研发"], "停用", { off: "user" }),
	]);
	const load = async () => {
		const plan = await loadVerificationPlan(owner.id, id, {
			mode: "people",
			personIds: ["VS-0"],
		});
		assert.ok(plan?.ready);
		assert.doesNotMatch(JSON.stringify(plan), /样例姓名|demo.invalid/);
		return plan.people[0]?.claims.map((c) => [c.conditionId, c.pending.length]);
	};
	assert.deepEqual(await load(), [
		["one", 1],
		["two", 1],
		["three", 0],
	]);
	const restore = answerChat((_, prompt) =>
		prompt.includes("岗位职责") ? { elements: [] } : success(prompt),
	);
	try {
		assert.deepEqual((await verified(id, people("VS-0"))).counts, {
			verified: 0,
			cached: 0,
			failed: 1,
		});
		assert.deepEqual(await load(), [
			["one", 0],
			["two", 1],
			["three", 0],
		]);
		assert.equal((await listed(id)).total, 1, "只差加分项的人已经在名单上");
	} finally {
		restore();
	}
});

/** 每次请求问的是哪条判据、问了几段。 */
const byCriterion = (prompts: readonly string[]) =>
	prompts.reduce<Record<string, number>>((counts, prompt) => {
		const { criterion, segments } = JSON.parse(prompt) as Prompted & {
			criterion: string;
		};
		counts[criterion] = (counts[criterion] ?? 0) + segments.length;
		return counts;
	}, {});

test("一条必须项不符就不再读这个人的其余条件；要读的段少的条件先读，加分项只读留下的人", async () => {
	const id = await turnOf(owner, [
		// 全部十五人都命中，段数最多，应排在后面。
		judged("wide", ["研发"], "宽条件"),
		judged("bonus", ["研发"], "附加项", { mode: "boost" }),
		judged("veto", ["职责1"], "踩线项", { mode: "exclude" }),
	]);
	const prompts: string[] = [];
	const restore = answerChat((system, prompt) => {
		prompts.push(prompt);
		return each((text) => {
			if (prompt.includes("踩线项")) return text.includes("职责1，") ? yes : no;
			return /职责[0246]，/.test(text) ? yes : no;
		})(system, prompt);
	});
	try {
		const picked = ids.slice(0, 8);
		const { counts, progress } = await verified(id, people(...picked));
		assert.deepEqual(counts, { verified: 8, cached: 0, failed: 0 });
		assert.equal(progress.at(-1)?.confirmed, 4);
		assert.equal(progress.at(-1)?.excluded, 4);
		assert.deepEqual(byCriterion(prompts), {
			踩线项: 1,
			宽条件: 7,
			附加项: 4,
		});
		const outcome = await listed(id, {}, "excluded");
		const vetoed = outcome.results.find((r) => r.person.personId === "VS-1");
		assert.equal(vetoed?.verification.status, "unfit");
		assert.equal(vetoed?.verification.claims[0]?.status, "pending");
	} finally {
		restore();
	}
});

test("两条必须项：第一条就不符的人不为第二条发请求", async () => {
	const id = await turnOf(owner, [
		judged("a", ["研发"], "先问的"),
		judged("b", ["研发"], "后问的"),
	]);
	const prompts: string[] = [];
	const restore = answerChat((system, prompt) => {
		prompts.push(prompt);
		return each((text) => (text.includes("职责5，") ? yes : no))(
			system,
			prompt,
		);
	});
	try {
		await verified(id, people(...ids.slice(0, 8)));
		assert.deepEqual(byCriterion(prompts), { 先问的: 8, 后问的: 1 });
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
		const plan = await loadVerificationPlan(owner.id, id, {
			mode: "people",
			personIds: ["VS-1"],
		});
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
	const completed = { ...entry, score: 90, quote: "主导研发" };
	await saveVerdicts([completed, completed]);
	await saveVerdicts([{ ...completed, score: 100, quote: "研发" }]);
	const row = (await listed(id)).results.find(
		(r) => r.person.personId === "VS-1",
	);
	assert.partialDeepStrictEqual(row?.verification.claims[0], {
		status: "fit",
		score: 90,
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
		assert.equal(
			rubricVersion(),
			`assess-v6:${fingerprint}:synthetic-other:default`,
		);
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

test("同一人被两个请求同时核验只调一次；别的实例抢先落盘时，迟到的核验以已生效的结论为准", async () => {
	const { saveVerdicts } = await import("#/capabilities/search/judged");
	const criterion = "跨实例并行核验";
	const id = await turn(owner, criterion);
	const entered = Promise.withResolvers<void>();
	const resume = Promise.withResolvers<void>();
	let calls = 0;
	const restore = answerChat(async (_, prompt) => {
		calls++;
		entered.resolve();
		await resume.promise;
		return { elements: [{ n: segmentNumber(prompt), ...no }] };
	});
	try {
		const slow = await post(id, people("VS-0"));
		await entered.promise;
		const twin = await post(id, people("VS-0"));
		const plan = await loadVerificationPlan(owner.id, id, {
			mode: "people",
			personIds: ["VS-0"],
		});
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
		for (const { progress } of [await reported(slow), await reported(twin)])
			assert.equal(progress.at(-1)?.confirmed, 1);
		assert.equal(calls, 1);
	} finally {
		resume.resolve();
		restore();
	}
});

async function listed(
	turnId: string,
	filters: SearchFilters = {},
	view?: "roster" | "excluded" | "pool",
	limit = RESULT_MAX,
) {
	const { rows } = await pool.query<{ spec: SearchSpec }>(
		"select spec from search_turn where id=$1",
		[turnId],
	);
	const spec = rows[0]?.spec;
	assert.ok(spec);
	const outcome = await execute(spec, turnId, filters, limit, view);
	assert.ok(outcome.order === "evidence");
	return outcome;
}

test("筛选口径与名单一致：筛掉的段不送去核验，筛掉的人不触发核验", async () => {
	const id = await turn(owner, "筛选口径");
	const filters = { kind: "external" } satisfies SearchFilters;
	assert.equal((await listed(id, filters)).unread, 1);
	const prompts: string[] = [];
	const restore = answerChat((system, prompt) => {
		prompts.push(prompt);
		return each(() => ({ ...yes, quote: "参与研发支持" }))(system, prompt);
	});
	try {
		for (const ask of [{ mode: "frontier" }, people("VS-0", MULTI)]) {
			const { counts, progress } = await verified(id, { ...ask, filters });
			assert.equal(progress[0]?.total, 1, "被筛掉的人不计数");
			assert.equal(counts.failed, 0);
		}
		assert.equal(prompts.length, 1);
		assert.match(prompts[0] ?? "", /多段乙/);
		assert.doesNotMatch(prompts[0] ?? "", /多段甲|职责0/);
		assert.equal((await listed(id, filters)).total, 1);
		const whole = await listed(id);
		assert.equal(whole.total, 0, "不筛选时另一段还没读，不能算确认");
		assert.equal(whole.unread, 16);
		const plan = await loadVerificationPlan(owner.id, id, {
			mode: "people",
			personIds: [MULTI],
		});
		assert.ok(plan?.ready);
		assert.equal(plan.people[0]?.claims[0]?.pending.length, 1);
	} finally {
		restore();
	}
});

test("不在这次搜索候选人里的人不核验：没过确定的条件、被排除、范围外或编号不存在", async () => {
	const id = await turnOf(owner, [
		judged("dev", ["研发"], "只核验候选人"),
		{
			id: "no-external",
			label: "有外部经历",
			mode: "exclude",
			from: "experience",
			predicate: { kind: "compare", col: "kind", op: "=", value: "external" },
		},
		person("level", "P7"),
	]);
	let calls = 0;
	const restore = answerChat((system, prompt) => {
		calls++;
		return each(() => yes)(system, prompt);
	});
	try {
		const { counts, progress } = await verified(
			id,
			people("VS-0", "VS-1", MULTI, "nobody"),
		);
		assert.deepEqual(counts, { verified: 1, cached: 0, failed: 0 });
		assert.equal(progress[0]?.total, 1);
		assert.equal(calls, 1);
		assert.deepEqual(
			(await listed(id)).results.map((r) => r.person.personId),
			["VS-0"],
		);
		assert.equal(
			(await post(id, people("VS-14", MULTI), { actor: other })).status,
			404,
			"别人的搜索读不到",
		);
	} finally {
		restore();
	}
});

test("加分项没读成不动去留：必须项已定的人照样留下或归入不符，不符的人不再读加分项", async () => {
	const required = "研发已决";
	const id = await turnOf(owner, [
		judged("must", ["研发"], required),
		judged("bonus", ["研发"], "附加研发", { mode: "boost" }),
	]);
	const { saveVerdicts } = await import("#/capabilities/search/judged");
	const plan = await loadVerificationPlan(owner.id, id, {
		mode: "people",
		personIds: ["VS-0", "VS-1"],
	});
	assert.ok(plan?.ready);
	await saveVerdicts(
		plan.people.map((p) => {
			const content = p.claims[0]?.pending[0]?.content;
			assert.ok(content);
			const fit = p.personId === "VS-0";
			return {
				content,
				criterion: required,
				verdict: fit ? "fit" : "unfit",
				score: fit ? 95 : null,
				quote: null,
				reason: null,
			} as const;
		}),
	);
	let calls = 0;
	const restore = answerChat(() => {
		calls++;
		return { elements: [] };
	});
	try {
		const { counts, progress } = await verified(id, people("VS-0", "VS-1"));
		assert.deepEqual(counts, { verified: 0, cached: 1, failed: 1 });
		assert.equal(progress[0]?.excluded, 1);
		assert.equal(calls, 2, "只为留下的人问加分项，问两次");
		const outcome = await listed(id);
		assert.deepEqual(
			outcome.results.map((r) => r.person.personId),
			["VS-0"],
		);
		assert.equal(outcome.excluded, 1);
	} finally {
		restore();
	}
});

test("已有边界结论、另一段还没核验：不算确认，核验只读剩下那段并得出最终去留", async () => {
	const { saveVerdicts } = await import("#/capabilities/search/judged");
	for (const mode of ["must", "exclude"] as const) {
		const criterion = `边界未完-${mode}`;
		const id = await turnOf(owner, [
			judged("dev", ["研发"], criterion, { mode }),
		]);
		const row = async (view: "roster" | "excluded" | "pool") =>
			(await listed(id, {}, view)).results.find(
				(r) => r.person.personId === MULTI,
			);
		const plan = await loadVerificationPlan(owner.id, id, {
			mode: "people",
			personIds: [MULTI],
		});
		assert.ok(plan?.ready);
		const pending = plan.people[0]?.claims[0]?.pending ?? [];
		assert.equal(pending.length, 2);
		const read = pending.find((s) => s.text.includes("多段甲"));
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
		assert.equal(await row("roster"), undefined);
		const known = await row("pool");
		assert.ok(known);
		assert.equal(known.verification.status, "borderline");
		assert.ok(needsVerification(known.verification.claims));

		const prompts: string[] = [];
		const restore = answerChat((system, prompt) => {
			prompts.push(prompt);
			return each(() => yes)(system, prompt);
		});
		try {
			await verified(id, people(MULTI));
			assert.equal(prompts.length, 1);
			assert.match(prompts[0] ?? "", /多段乙/);
			assert.doesNotMatch(prompts[0] ?? "", /多段甲/);
			const settled = await row(mode === "must" ? "roster" : "excluded");
			assert.ok(settled);
			assert.equal(settled.verification.claims[0]?.status, "fit");
			assert.equal(settled.verification.claims[0]?.complete, true);
			assert.ok(!needsVerification(settled.verification.claims));
		} finally {
			restore();
		}
	}
});

test("重新核验：整个重读，新结论覆盖缓存，人随之移出或回到名单；没成功时旧结论原样保留", async () => {
	const criterion = "重新核验";
	const id = await turn(owner, criterion);
	let calls = 0;
	let answer: object | null = yes;
	const restore = answerChat((_, prompt) => {
		calls++;
		return {
			elements: answer ? [{ n: segmentNumber(prompt), ...answer }] : [],
		};
	});
	const where = async () => {
		const at = async (view: "roster" | "excluded") =>
			(await listed(id, {}, view)).results.some(
				(r) => r.person.personId === "VS-2",
			);
		return (await at("roster"))
			? "名单"
			: (await at("excluded"))
				? "不符"
				: null;
	};
	const once = (force?: boolean) =>
		verified(id, { ...people("VS-2"), ...(force && { force }) });
	try {
		await once();
		assert.equal(await where(), "名单");
		assert.equal((await once()).counts.cached, 1);
		assert.equal(calls, 1, "没要求重新核验时直接用缓存");

		answer = no;
		const again = await once(true);
		assert.equal(calls, 2);
		assert.equal(again.progress[0]?.done, 0, "重读的人不算已完成");
		assert.equal(await where(), "不符");
		assert.deepEqual(await savedVerdicts(criterion), [
			{ ...no, score: null, quote: null },
		]);

		answer = null;
		assert.equal((await once(true)).counts.failed, 1);
		assert.equal(await where(), "不符");
		assert.equal((await savedVerdicts(criterion))[0]?.verdict, "unfit");

		answer = yes;
		await once(true);
		assert.equal(await where(), "名单");
	} finally {
		restore();
	}
});

test("重新核验的请求在开始读之前就断开了：一次都不问，也不挡住后来的那一次", async () => {
	const id = await turn(owner, "没开始就断开");
	const gone = new AbortController();
	gone.abort();
	let calls = 0;
	const restore = answerChat((_, prompt) => {
		calls++;
		return success(prompt);
	});
	try {
		const ask = { ...people("VS-3"), force: true };
		const dropped = await post(id, ask, { signal: gone.signal });
		assert.equal(await dropped.text(), "");
		assert.equal(calls, 0);
		assert.equal((await verified(id, ask)).counts.verified, 1);
		assert.equal(calls, 1);
	} finally {
		restore();
	}
});

test("自动核验固定在最前的 150 人，刷新与重试不外扩；接着看再往后读；全部不符时说明还剩多少", async () => {
	await seed(
		Array.from({ length: 170 }, (_, i) => ({
			personId: `QC-${String(i).padStart(3, "0")}`,
			name: `质检样例${i}`,
			segments: [{ title: "质检", department: `质检${i}组`, months: 12 }],
		})),
	);
	const id = await turnOf(owner, [judged("qc", ["质检"], "质检负责人")]);
	const queue = async () =>
		(await listed(id, {}, "pool")).results.map((r) => r.person.personId);
	const before = await queue();
	const sizes: number[] = [];
	const asked = new Set<string>();
	let answer: (text: string) => object | null = () => no;
	let running = 0;
	let peak = 0;
	const restore = answerChat(async (system, prompt) => {
		peak = Math.max(peak, ++running);
		await new Promise((resolve) => setTimeout(resolve, 10));
		running--;
		const { segments } = JSON.parse(prompt) as Prompted;
		sizes.push(segments.length);
		for (const { text } of segments) asked.add(text);
		return each((text) => answer(text))(system, prompt);
	});
	try {
		assert.equal((await listed(id)).frontierUnread, 150);
		const first = await verified(id);
		assert.deepEqual(first.counts, { verified: 150, cached: 0, failed: 0 });
		assert.equal(
			sizes.length,
			Math.ceil(150 / 12),
			"没有原文的段统一按十二段合批",
		);
		assert.equal(peak, 4, "无原文合批也能跑满并发");
		assert.equal(asked.size, 150);
		const outcome = await listed(id);
		assert.deepEqual(outcome.empty, {
			kind: "allExcluded",
			excluded: 150,
			remaining: 20,
		});
		assert.deepEqual([outcome.unread, outcome.frontierUnread], [20, 0]);
		assert.deepEqual(await queue(), before, "先后不随结论变");

		sizes.length = 0;
		assert.deepEqual((await verified(id)).counts, {
			verified: 0,
			cached: 150,
			failed: 0,
		});
		assert.equal(sizes.length, 0, "一直不符也不自行往后读");

		answer = () => ({
			quote: null,
			verdict: "borderline",
			score: 40,
			reason: "部分相关",
		});
		const more = await verified(id, { mode: "more" });
		assert.deepEqual(more.counts, { verified: 20, cached: 0, failed: 0 });
		assert.equal(more.progress[0]?.total, 20, "接着看只算这一批");
		assert.deepEqual(
			(await listed(id)).results.map((r) => r.person.personId),
			before.slice(150),
		);
	} finally {
		restore();
	}
});

test("进程内直接核验与接口同一套：不可见的搜索返回空，缓存命中当场报出进度", async () => {
	const id = await turn(owner, "本人主导研发");
	assert.equal(await verifyTurn(other.id, id, { mode: "frontier" }), null);
	const opened = await openVerification(owner.id, id, {
		mode: "people",
		personIds: ["VS-0"],
	});
	assert.ok(opened?.ready);
	const seen: number[] = [];
	const done = opened.run({ onProgress: (p) => seen.push(p.done) });
	assert.deepEqual(seen, [1]);
	assert.deepEqual(await done, { verified: 0, cached: 1, failed: 0 });
});

test("同一请求只交出首段就能通过 SSE 读到正式名单，截断重试只补余下十一段", async () => {
	const criterion = "独立负责抽检";
	await seed(
		Array.from({ length: 12 }, (_, i) => ({
			personId: `stream-${i}`,
			name: `抽检样例${i}`,
			segments: [{ title: "抽检", department: `抽检${i}组`, months: 12 }],
		})),
	);
	const id = await turnOf(owner, [judged("qc", ["抽检"], criterion)]);
	const release = Promise.withResolvers<void>();
	const arrived = Promise.withResolvers<void>();
	const calls: string[][] = [];
	const restore = answerChat((_, body) => {
		const { segments } = JSON.parse(body) as Prompted;
		calls.push(segments.map((s) => s.text));
		const items = segments.map(({ n }) => ({ n, ...yes }));
		if (calls.length > 1) return { elements: items };
		async function* partial() {
			yield `{"elements":[${JSON.stringify(items[0])},{"n":`;
			await release.promise;
		}
		return new AssessmentStream(partial(), "length");
	});
	try {
		const response = await post(id, { mode: "more" });
		assert.ok(response.body);
		const events: VerifyStreamEvent[] = [];
		const reading = readEvents<VerifyStreamEvent>(response.body, (event) => {
			events.push(event);
			if (event.type === "progress" && event.rosterChanged) arrived.resolve();
		});
		const timeout = setTimeout(
			() => arrived.reject(new Error("首条未提前交付")),
			3000,
		);
		try {
			await Promise.race([arrived.promise, reading]);
			assert.deepEqual(
				calls.map((c) => c.length),
				[12],
			);
			assert.equal((await savedVerdicts(criterion)).length, 1);
			const partial = await listed(id);
			assert.deepEqual([partial.total, partial.unread], [1, 11]);
			assert.equal(
				events.some((e) => e.type === "done"),
				false,
			);
			assert.ok(
				events.some(
					(e) => e.type === "progress" && e.rosterChanged && e.done === 1,
				),
			);
		} finally {
			clearTimeout(timeout);
			release.resolve();
			await reading;
		}
		assert.deepEqual(events.at(-1), {
			type: "done",
			verified: 12,
			cached: 0,
			failed: 0,
		});
		assert.equal(calls.length, 12);
		assert.deepEqual(calls.slice(1).flat().sort(), calls[0]?.slice(1).sort());
		assert.deepEqual((await verified(id, { mode: "more" })).counts, {
			verified: 0,
			cached: 0,
			failed: 0,
		});
		assert.equal(calls.length, 12);
		assert.equal((await listed(id)).total, 12);
	} finally {
		restore();
	}
});
