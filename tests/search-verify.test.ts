import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { VerifyStreamEvent } from "#/kernel/search/verification";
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
const { createTurn, settleAttempt, deleteSearch } = await import(
	"#/capabilities/search/turn-store"
);
const { loadVerificationPlan } = await import("#/capabilities/search/verify");
const { verifyPlan } = await import("#/agents/search/verify");
const { pool } = await import("#/platform/db");
const { criterionKey } = await import("#/capabilities/search/verdict");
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
	await seed(
		ids.map((personId, i) => ({
			personId,
			name: `样例姓名${i}`,
			org: i === 14 ? outside : ORG,
			segments: [
				{
					title: "研发",
					months: 12,
					description: `职责${i}，主导研发 样例姓名${i} ${personId} test@demo.invalid`,
				},
			],
		})),
	);
	owner = await login("verify.a", [ORG, outside]);
	other = await login("verify.b", [ORG]);
});
async function turn(actor: Session, criterion: string) {
	const { turnId, attempt } = await createTurn(actor.id, {
		kind: "sentence",
		text: "研发",
	});
	assert.ok(attempt);
	await settleAttempt(turnId, attempt, {
		spec: { query: { conditions: [judged("dev", ["研发"], criterion)] } },
	});
	return turnId;
}
function post(
	turnId: string,
	personIds: string[],
	actor = owner,
	signal?: AbortSignal,
	from = origin,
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
			body: JSON.stringify({ turnId, personIds }),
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
	const { turnId } = await createTurn(owner.id, {
		kind: "sentence",
		text: "研发",
	});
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
		assert.equal(
			(
				await pool.query(
					"select 1 from experience_verdict where criterion_key=$1",
					[criterionKey(criterion)],
				)
			).rowCount,
			0,
		);
	} finally {
		blocked.resolve();
		restore();
	}
});

test("按同一套条件和沙箱谓词召回，多条件中有一个失败就不写入该人的任何新结论", async () => {
	const { turnId, attempt } = await createTurn(owner.id, {
		kind: "sentence",
		text: "多条件",
	});
	assert.ok(attempt);
	const query = {
		conditions: [
			judged("one", ["研发"], "研发职责", { where: "e.months >= 12" }),
			judged("two", ["研发"], "岗位职责", { mode: "boost" }),
			judged("three", ["研发"], "短期岗位", {
				mode: "exclude",
				where: "e.months < 12",
			}),
			judged("four", ["研发"], "停用", { off: "user" }),
		],
	};
	await settleAttempt(turnId, attempt, { spec: { query } });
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
		assert.equal(rubricVersion(), "assess-v2:synthetic-other");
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
					"experience_verdict_tri_state_v1",
			);
	} finally {
		process.env.LLM_MODEL = model;
	}
});

test("两次独立请求并发未命中时，迟到的核验也返回已落盘的结论", async () => {
	const id = await turn(owner, "跨实例并行核验");
	const entered = Promise.withResolvers<void>();
	const resume = Promise.withResolvers<void>();
	let calls = 0;
	const restore = answerChat(async () => {
		if (++calls === 1) {
			entered.resolve();
			await resume.promise;
			return { items: [{ n: 1, verdict: "unfit" }] };
		}
		return success;
	});
	try {
		const slow = await post(id, ["VS-0"]);
		await entered.promise;
		const fast = parse(await (await post(id, ["VS-0"])).text());
		resume.resolve();
		const late = parse(await slow.text());
		assert.equal(calls, 2);
		assert.equal(fast[0]?.type === "person" && fast[0].result.status, "fit");
		assert.deepEqual(late[0], fast[0]);
	} finally {
		resume.resolve();
		restore();
	}
});

test("加分核验失败保留必须条件已决的符合与不符", async () => {
	const { turnId, attempt } = await createTurn(owner.id, {
		kind: "sentence",
		text: "已决状态",
	});
	assert.ok(attempt);
	const required = "研发已决";
	await settleAttempt(turnId, attempt, {
		spec: {
			query: {
				conditions: [
					judged("must", ["研发"], required),
					judged("bonus", ["研发"], "附加研发", { mode: "boost" }),
				],
			},
		},
	});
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
