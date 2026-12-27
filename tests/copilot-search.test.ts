import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { UI_ORIGIN } from "#/kernel/audit";
import { historyKey } from "#/kernel/history";
import type {
	CopilotStreamEvent,
	CopilotTurnInput,
} from "#/kernel/workspace-ops";
import type { Actor } from "#/platform/auth/access";
import { claim } from "./conditions";
import {
	account,
	answerChat,
	answerCopilotStep,
	type CopilotTurn,
	exploreAndCapture,
	ORG,
	seed,
	setup,
} from "./fixture";

const stop = await setup();
after(stop);
process.env.BETTER_AUTH_SECRET =
	"synthetic-auth-test-secret-at-least-32-characters";
process.env.BETTER_AUTH_URL = "http://localhost:3100";
const ORIGIN = "http://localhost:3100";
const PASSWORD = "Synthetic-login-42!";

const sessions = await import("#/capabilities/workspace/sessions");
const { createCopilotSession } = await import("./seed-helpers");
const { withReadSnapshot } = await import("#/platform/db/snapshot");
const { pool } = await import("#/platform/db");
const { actorOf } = await import("#/platform/auth/access");
const { authenticateApiToken, createApiToken } = await import(
	"#/platform/auth/api-tokens"
);
const { planCommands } = await import("#/capabilities/executor");
const { commitCopilotProposal } = await import(
	"#/capabilities/workspace/commit"
);
const { poolAccessOf } = await import("#/kernel/auth");
const { resolveDeployment } = await import("#/kernel/modules");
const { COPILOT_INTERRUPTED, foldCopilotEvents } = await import(
	"#/kernel/workspace-ops"
);
const { withDeployment } = await import("#/platform/runtime/deployment");
const { executeQuery, queriesFor } = await import("#/capabilities/executor");
const { getSearchTurn } = await import("#/capabilities/search/turns");
const { createTurn } = await import("#/capabilities/search/turn-store");
const { askSearch } = await import("#/agents/search/ask");
const { workspaceQueries } = await import("#/agents/workspace/queries");
const { runCopilotTurn } = await import("#/agents/workspace/copilot");
const { handleCopilotStream } = await import("#/surfaces/http/copilot-sse");
const { handleAuth } = await import("#/platform/auth/auth");
const { manageAccount } = await import("#/capabilities/admin/accounts");
const { listHistory } = await import("#/capabilities/workspace/history");
const { listRecent, loadThread } = await import(
	"#/capabilities/search/turn-store"
);

const OUTSIDE = "合成外部集团";
const VERIFY_ORG = "合成核验集团";
const VERIFY_SKILL = "合成量化建模";
const WITHHELD = ["搜索甲", "搜索乙", "CS-A1", "CS-A2", "保密候选人"];

const skilled = (personId: string, name: string, org: string) => ({
	personId,
	name,
	org,
	segments: [
		{
			kind: "external" as const,
			months: 24,
			company: "合成星河",
			title: "算法工程师",
			extracted: { skills: ["推荐系统"] },
		},
	],
});

before(async () => {
	await seed([
		skilled("CS-A1", "搜索甲", ORG),
		skilled("CS-A2", "搜索乙", ORG),
		skilled("CS-B1", "范围外丙", OUTSIDE),
		...Array.from({ length: 5 }, (_, i) => ({
			...skilled(`CS-V${i}`, `核验样例${i}`, VERIFY_ORG),
			segments: [
				{
					kind: "external" as const,
					months: 24,
					company: "合成星河",
					title: "量化研究员",
					extracted: { skills: [VERIFY_SKILL] },
				},
			],
		})),
	]);
});

async function actorFor(
	id: string,
	auth: Parameters<typeof actorOf>[1] = { kind: "session" },
) {
	const {
		rows: [row],
	} = await pool.query<{
		name: string;
		username: string;
		role: string | null;
		access: string;
	}>(
		"select name,username,role,external_pool_access as access from auth_user where id=$1",
		[id],
	);
	assert.ok(row);
	return actorOf({ id, ...row, poolAccess: poolAccessOf(row.access) }, auth);
}

const views = async (userId: string) =>
	(
		await pool.query<{ person_ids: string[] }>(
			"select person_ids from audit_event where user_id=$1 and action='view' order by id",
			[userId],
		)
	).rows.map((r) => [...r.person_ids].sort());

const listedSessions = async (actor: Actor) =>
	(await listHistory(actor, { size: 50 })).rows.filter(
		(row) => row.kind === "session",
	);

const turnInput = (
	messages: CopilotTurnInput["messages"],
	context: CopilotTurnInput["context"] = { page: "other" },
): CopilotTurnInput => ({ messages, context, today: "2026-12-16" });

test("AI 助手替用户搜人：对话与页面上的人名不进搜索理解和经历核验，结果只给发起人、按发起人的范围读，令牌读名单先记访问", async () => {
	const owner = await account("cs_owner", [ORG]);
	const other = await account("cs_other", [ORG, OUTSIDE]);
	const admin = await account("cs_admin", [ORG, OUTSIDE]);
	await pool.query("update auth_user set role='admin' where id=$1", [admin]);
	const A = await actorFor(owner);

	const seen: CopilotTurn[] = [];
	const capture = exploreAndCapture();
	const stopStep = answerCopilotStep((t) => {
		seen.push(t);
		if (t.replies.length === 0) return [["ask_search", { query: "推荐系统" }]];
		return "找到两位做推荐系统的人。";
	});
	const events: CopilotStreamEvent[] = [];
	await runCopilotTurn(
		A,
		turnInput(
			[
				{ role: "user", text: "上次说的保密候选人很合适" },
				{ role: "assistant", text: "好的，记下了。" },
				{ role: "user", text: "再帮我找做推荐系统的人" },
			],
			{
				page: "person",
				turnId: "synthetic-turn",
				personId: "CS-A1",
				personName: "搜索甲",
				selectedPeople: [{ personId: "CS-A2", name: "搜索乙" }],
			},
		),
		{ onEvent: (event) => events.push(event) },
	).finally(() => {
		stopStep();
		capture.stop();
	});

	assert.ok(seen[0]?.tools.includes("ask_search"));
	assert.ok(!seen[0]?.tools.includes("search_talent"));
	assert.match(seen[0]?.system ?? "", /ask_search 发起搜索/);
	assert.match(seen[0]?.system ?? "", /必须把 fromTurnId 设为这个 turnId/);
	assert.doesNotMatch(
		seen[0]?.system ?? "",
		/synthetic-turn|搜索甲|2026-12-16/,
	);
	assert.match(
		seen[0]?.users.at(-1) ?? "",
		/^<page_context>.*synthetic-turn.*<\/page_context>\n<calendar>.*2026-12-16.*<\/calendar>\n\n再帮我找做推荐系统的人$/s,
	);
	assert.doesNotMatch(seen[0]?.users[0] ?? "", /page_context/);
	assert.doesNotMatch(seen[0]?.system ?? "", /页面上会给出|整理助手/);
	const { searches } = foldCopilotEvents(events);
	assert.equal(searches.length, 1);
	const [search] = searches;
	assert.ok(search);
	const asked = seen[1]?.replies[0] as {
		turnId: string;
		url: string;
		status: string;
		total: number;
		people: { personId: string; verification: { status: string } }[];
	};
	assert.ok(asked.people.every((p) => p.verification.status === "fit"));
	assert.equal(asked.turnId, search.turnId);
	assert.equal(asked.url, `/s/${search.turnId}`);
	assert.equal(asked.status, "ready");
	assert.equal(asked.total, 2, "范围外的人不算进命中人数");
	assert.deepEqual(asked.people.map((p) => p.personId).sort(), [
		"[[P1]]",
		"[[P2]]",
	]);
	for (const { body } of seen)
		assert.doesNotMatch(body, /CS-A[12]|搜索甲|搜索乙/);
	assert.equal((await listRecent(owner, 10)).length, 1);

	assert.ok(capture.bodies.length > 0, "搜索理解确实被调用了");
	for (const body of capture.bodies) {
		for (const secret of WITHHELD)
			assert.ok(!body.includes(secret), `盲区模型收到了「${secret}」`);
		assert.doesNotMatch(body, /selectedPeople|personName|记下了/);
	}

	for (const stranger of [other, admin])
		await assert.rejects(
			executeQuery(
				getSearchTurn,
				await actorFor(stranger),
				"copilot",
				{
					turnId: search.turnId,
				},
				{ zone: "workspace" },
			),
			/找不到这次搜索/,
			"别人的搜索读不到，管理员也一样",
		);

	const read = (await executeQuery(
		getSearchTurn,
		A,
		"copilot",
		{
			turnId: search.turnId,
		},
		{ zone: "workspace" },
	)) as { conditions: { label: string }[]; people: unknown[] };
	assert.ok(read.conditions.length > 0);
	assert.equal(read.people.length, 2);
	assert.deepEqual(await views(owner), [], "网页会话读搜索结果不单记访问");
	const issued = await createApiToken(owner, {
		name: "合成只读令牌",
		scope: "read",
		expiresInDays: 30,
	});
	const token = await authenticateApiToken(issued.token);
	assert.ok(token);
	await executeQuery(
		getSearchTurn,
		token,
		"mcp",
		{ turnId: search.turnId },
		{ zone: "workspace" },
	);
	assert.deepEqual(await views(owner), [["CS-A1", "CS-A2"]]);

	const asking = exploreAndCapture();
	await executeQuery(
		askSearch(),
		token,
		"mcp",
		{ query: "推荐系统" },
		{ zone: "workspace" },
	).finally(() => asking.stop());
	assert.deepEqual(
		(
			await pool.query(
				"select channel, token_id from audit_event where user_id=$1 and action='search' order by id",
				[owner],
			)
		).rows,
		[
			{ channel: "copilot", token_id: null },
			{ channel: "mcp", token_id: issued.summary.id },
		],
		"发起的搜索记下是经助手还是经哪个令牌",
	);

	// 多轮追问带回上一轮发起的搜索编号，助手可直接续查或沿原链补充条件。
	let followUpInput = "";
	const stopFollowUp = answerCopilotStep((t) => {
		followUpInput = t.assistants.join("\n");
		return "已收到。";
	});
	await runCopilotTurn(
		A,
		turnInput([
			{ role: "user", text: "帮我找做推荐系统的人" },
			{
				role: "assistant",
				text: "找到两位做推荐系统的人。",
				searches: [search],
			},
			{ role: "user", text: "再筛选在合成星河待过的" },
		]),
	).finally(stopFollowUp);
	assert.ok(followUpInput.includes(search.turnId));
});

test("按需求搜人：没配搜索理解时哪里都不出现；中途停下记为已停止", async () => {
	const owner = await account("cs_stop", [ORG]);
	const A = await actorFor(owner);
	const saved = {
		LLM_MODEL: process.env.LLM_MODEL,
		COPILOT_BASE_URL: process.env.COPILOT_BASE_URL,
		COPILOT_MODEL: process.env.COPILOT_MODEL,
	};
	process.env.COPILOT_BASE_URL = process.env.LLM_BASE_URL;
	process.env.COPILOT_MODEL = "fake";
	delete process.env.LLM_MODEL;
	const seen: CopilotTurn[] = [];
	const stopStep = answerCopilotStep((t) => {
		seen.push(t);
		return "好的。";
	});
	try {
		for (const channel of ["copilot", "mcp"] as const)
			assert.ok(
				!queriesFor(A, channel, {
					zone: "workspace",
					queries: workspaceQueries(),
				}).some((q) => q.toolName === "ask_search"),
			);
		await assert.rejects(
			executeQuery(
				askSearch(),
				A,
				"copilot",
				{ query: "推荐系统" },
				{ zone: "workspace" },
			),
			/AI 搜索还没开通/,
		);
		await runCopilotTurn(A, turnInput([{ role: "user", text: "找人" }]));
		assert.ok(!seen[0]?.tools.includes("ask_search"));
		assert.ok(seen[0]?.tools.includes("search_talent"));
		assert.doesNotMatch(seen[0]?.system ?? "", /ask_search/);
	} finally {
		stopStep();
		for (const [key, value] of Object.entries(saved))
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
	}

	const stopping = new AbortController();
	await assert.rejects(
		executeQuery(
			askSearch(),
			A,
			"copilot",
			{ query: "推荐系统" },
			{
				zone: "workspace",
				signal: stopping.signal,
				artifact: () => stopping.abort(),
			},
		),
	);
	const [stopped] = await listRecent(owner, 1);
	assert.ok(stopped);
	const turn = (await loadThread(owner, stopped.turnId))?.at(-1);
	assert.equal(turn?.fault, "stopped");
});

async function login(username: string) {
	const response = await handleAuth(
		new Request(`${ORIGIN}/api/auth/sign-in/username`, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				origin: ORIGIN,
				"x-forwarded-for": "192.0.2.80",
			},
			body: JSON.stringify({ username, password: PASSWORD }),
		}),
	);
	assert.equal(response.status, 200, await response.clone().text());
	return response.headers
		.getSetCookie()
		.map((c) => c.split(";")[0])
		.join("; ");
}

function streamRequest(
	cookie: string,
	body: unknown,
	{ origin = ORIGIN, signal }: { origin?: string; signal?: AbortSignal } = {},
) {
	return handleCopilotStream(
		new Request(`${ORIGIN}/api/copilot`, {
			method: "POST",
			headers: {
				host: "localhost:3100",
				origin,
				cookie,
				"content-type": "application/json",
			},
			body: JSON.stringify(body),
			signal,
		}),
	);
}

const eventsOf = async (response: Response) =>
	(await response.text())
		.split("\n\n")
		.filter(Boolean)
		.flatMap((frame) => {
			const data = frame.split("\n").find((line) => line.startsWith("data: "));
			return data
				? [JSON.parse(data.slice("data: ".length)) as CopilotStreamEvent]
				: [];
		});

test("AI 助手流式入口：模块关闭不存在，未登录、无权与跨源被拒；按顺序推进度、正文与结果，停止即中止", async () => {
	for (const [username, poolAccess] of [
		["cs.operator", "operate"],
		["cs.reader", "read"],
	] as const)
		await manageAccount({
			action: "create",
			orgs: [ORG],
			username,
			name: username,
			password: PASSWORD,
			poolAccess,
		});
	const operator = await login("cs.operator");
	const reader = await login("cs.reader");
	const body = turnInput([{ role: "user", text: "我有哪些清单" }]);

	await withDeployment(resolveDeployment({ TALENT_EDITION: "search" }), () =>
		streamRequest(operator, body).then((r) => assert.equal(r.status, 404)),
	);
	assert.equal((await streamRequest("", body)).status, 401);
	assert.equal(
		(await streamRequest(operator, body, { origin: "http://evil.invalid" }))
			.status,
		403,
	);
	await withDeployment(
		resolveDeployment({ TALENT_MODULES: "pool,copilot" }),
		() => streamRequest(reader, body).then((r) => assert.equal(r.status, 403)),
	);
	assert.equal((await streamRequest(operator, { messages: [] })).status, 400);

	const stopStep = answerCopilotStep((t) =>
		t.replies.length === 0
			? [["list_sourcing_lists", {}]]
			: "你目前有这些清单。",
	);
	const response = await streamRequest(operator, body);
	assert.equal(response.status, 200);
	assert.match(
		response.headers.get("content-type") ?? "",
		/text\/event-stream/,
	);
	const events = await eventsOf(response).finally(stopStep);
	assert.deepEqual(
		events.map((e) => e.type),
		["session", "activity", "activity", "text", "settled"],
		"模型一个字一个字给的正文攒成一段再推",
	);
	const [started, finished] = events.flatMap((e) =>
		e.type === "activity" ? [e.activity] : [],
	);
	assert.equal(started?.label, "查看寻访清单");
	assert.equal(started?.state, "running");
	assert.equal(finished?.id, started?.id);
	assert.equal(finished?.state, "done");
	const said = events.flatMap((e) => (e.type === "text" ? [e.text] : []));
	assert.equal(said.join(""), "你目前有这些清单。");
	const first = events[0],
		last = events.at(-1);
	assert.ok(first?.type === "session" && last?.type === "settled");
	const actor = await actorFor(
		(await pool.query("select id from auth_user where username='cs.operator'"))
			.rows[0].id,
	);
	const sessionId = first.session.id;
	assert.equal(
		(await streamRequest(reader, { ...body, sessionId })).status,
		404,
	);
	assert.equal(
		(await streamRequest(operator, { ...body, extra: "a".repeat(512 * 1024) }))
			.status,
		413,
	);
	const detail = await sessions.loadCopilotSession(actor, sessionId);
	assert.equal(detail?.title, "我有哪些清单");
	assert.deepEqual(
		detail?.messages.map((m) => m.role),
		["user", "assistant"],
	);
	assert.equal(detail?.activeRun, null);
	assert.ok(last.message.id > 0);
	assert.deepEqual(detail?.messages[1], last.message, "结束事件带的就是定稿");
	assert.deepEqual(last.message.activities, [finished]);
	assert.equal(last.message.text, "你目前有这些清单。");
	assert.equal(last.message.status, "done");
	assert.deepEqual(
		foldCopilotEvents(events),
		{ ...foldCopilotEvents(events.slice(0, -1)), status: "done" },
		"页面边收边显示的内容与定稿一致",
	);
	assert.equal(
		(await streamRequest(operator, { ...body, sessionId: "missing" })).status,
		404,
	);

	const capture = exploreAndCapture();
	const prior: CopilotTurn[] = [];
	const searchStep = answerCopilotStep((t) => {
		prior.push(t);
		return t.replies.length
			? "已找到"
			: [["ask_search", { query: "推荐系统" }]];
	});
	const searchEvents = await eventsOf(
		await streamRequest(operator, { ...body, sessionId }),
	).finally(() => {
		capture.stop();
		searchStep();
	});
	assert.deepEqual(prior[0]?.assistants, ["你目前有这些清单。"]);
	const [initial, event] = searchEvents.filter((e) => e.type === "search");
	assert.equal(initial?.search.status, "running");
	assert.equal(event?.search.status, "ready");
	assert.equal(initial?.search.turnId, event?.search.turnId);
	assert.ok(event);
	assert.ok(
		searchEvents.indexOf(event) <
			searchEvents.findIndex((e) => e.type === "text"),
	);
	const foreign = await actorFor(await account("foreign_chain", [ORG]));
	await assert.rejects(
		sessions.beginCopilotTurn(foreign, {
			userText: "合成",
			searchRootId: event.search.turnId,
		}),
		/找不到这次搜索/,
	);
	const continued = await sessions.loadCopilotSession(actor, sessionId);
	assert.equal(continued?.searchRootId, event.search.turnId);
	assert.deepEqual(continued?.messages.at(-1)?.searches, [event.search]);
	assert.equal(continued?.messages.length, 4);
	assert.equal(continued?.latestTurnId, event.search.turnId);
	const failed = await eventsOf(
		await streamRequest(operator, { ...body, sessionId }),
	);
	const failure = failed.at(-1);
	assert.ok(failure?.type === "settled");
	assert.equal(failure.message.status, "failed");
	assert.match(failure.message.text, /请稍后再试/);
	let reached = () => {};
	const asked = new Promise<void>((resolve) => {
		reached = resolve;
	});
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	const holdStep = answerCopilotStep(async (turn) => {
		if (!turn.replies.length) return [["list_sourcing_lists", {}]];
		reached();
		await held;
		return "来晚了的回答";
	});
	const stopping = new AbortController();
	try {
		const pending = await streamRequest(operator, body, {
			signal: stopping.signal,
		});
		assert.equal(pending.status, 200);
		const reading = eventsOf(pending);
		await asked;
		stopping.abort();
		const frames = await reading;
		assert.deepEqual(
			frames.map((e) => e.type),
			["session", "activity", "activity"],
		);
		const started = frames[0];
		assert.ok(started?.type === "session");
		const id = started.session.id;
		const join = (method: string, cookie = operator) =>
			handleCopilotStream(
				new Request(`${ORIGIN}/api/copilot?sessionId=${id}`, {
					method,
					headers: { host: "localhost:3100", origin: ORIGIN, cookie },
				}),
			);
		for (const method of ["GET", "DELETE"])
			assert.equal((await join(method, reader)).status, 404);
		assert.equal(await sessions.hasCopilotSession(actor, id), true);
		assert.equal(await sessions.hasCopilotSession(actor, "missing"), false);
		assert.equal(
			(await streamRequest(operator, { ...body, sessionId: id })).status,
			409,
		);
		const midway = await sessions.loadCopilotSession(actor, id);
		assert.equal(midway?.running, true);
		assert.ok(midway?.activeRun);
		assert.deepEqual(
			midway.messages.map((m) => m.role),
			["user"],
			"没定稿的回复不是消息，要从正在进行的运行里看",
		);
		const readingAgain = eventsOf(await join("GET"));
		const sibling = eventsOf(await join("GET"));
		assert.deepEqual(await (await join("DELETE")).json(), { stopped: true });
		const replay = await readingAgain;
		assert.deepEqual(replay, await sibling);
		const stopped = (await sessions.loadCopilotSession(actor, id))?.messages.at(
			-1,
		);
		assert.equal(stopped?.text, "已停止");
		assert.equal(stopped?.status, "stopped");
		const ended = { type: "settled", message: stopped };
		assert.deepEqual(
			replay,
			[...frames.slice(1), ended],
			"重新连上的从头补齐这次回复的事件，结束事件带着定稿",
		);
		assert.deepEqual(
			await eventsOf(await join("GET")),
			[ended],
			"回复结束之后才连上的，收到的是它怎么结束的",
		);
		assert.deepEqual(await (await join("DELETE")).json(), { stopped: false });

		const lost = await sessions.beginCopilotTurn(actor, {
			sessionId: id,
			userText: "模拟重启",
		});
		const loseLease = () =>
			pool.query(
				"update run set lease_until = now() - interval '1 second' where id = $1",
				[lost.run.id],
			);
		await loseLease();
		const recovered = await sessions.loadCopilotSession(actor, id);
		assert.equal(recovered?.running, false);
		assert.equal(recovered?.activeRun, null);
		assert.equal(recovered?.messages.at(-1)?.status, "failed");
		assert.equal(recovered?.messages.at(-1)?.text, COPILOT_INTERRUPTED);
		assert.equal((await listedSessions(actor))[0]?.running, false);
		assert.deepEqual(await eventsOf(await join("GET")), [
			{ type: "interrupted" },
		]);

		const orphan = await createTurn(
			actor.id,
			{
				kind: "spec",
				spec: { conditions: [claim("合成")] },
			},
			UI_ORIGIN,
		);
		const progress: CopilotStreamEvent[] = [
			{ type: "text", text: "先查一下。" },
			{ type: "text-reset" },
			{
				type: "activity",
				activity: { id: "a", label: "查看寻访清单", state: "done" },
			},
			{
				type: "search",
				search: { turnId: orphan.turnId, title: "合成", status: "running" },
			},
			{ type: "text", text: "说到一半" },
		];
		for (const [i, event] of progress.entries())
			await pool.query(
				"insert into run_event (run_id, seq, type, payload) values ($1, $2, $3, $4)",
				[lost.run.id, i + 1, event.type, event],
			);
		const half = (await sessions.loadCopilotSession(actor, id))?.messages.at(
			-1,
		);
		assert.ok(half && half.id < 0, "还没落库的消息编号为负");
		assert.deepEqual(
			[half.status, half.text, half.activities, half.searches],
			[
				"failed",
				`说到一半\n${COPILOT_INTERRUPTED}`,
				[{ id: "a", label: "查看寻访清单", state: "done" }],
				[{ turnId: orphan.turnId, title: "合成", status: "failed" }],
			],
		);
		assert.deepEqual(
			(await listHistory(actor, { size: 50 })).rows.filter(
				(row) => row.kind === "search",
			),
			[],
			"还没定稿的回复发起的搜索也归在对话名下",
		);
		const stored = () =>
			pool.query<{ role: string; run: string }>(
				`select m.role, x.status as run from copilot_message m, run x
				 where m.session_id = $1 and x.id = $2 order by m.id desc limit 1`,
				[id, lost.run.id],
			);
		assert.deepEqual(
			(await stored()).rows,
			[{ role: "user", run: "running" }],
			"读对话和列表都不改库",
		);

		const next = await sessions.beginCopilotTurn(actor, {
			sessionId: id,
			userText: "再来一次",
		});
		const continued = await sessions.loadCopilotSession(actor, id);
		assert.equal(continued?.activeRun?.id, next.run.id);
		const kept = continued?.messages.at(-2);
		assert.ok(kept && kept.id > 0);
		assert.deepEqual(
			{ ...kept, id: half.id },
			half,
			"下次发话时补记的与先前呈现的一字不差",
		);
		assert.equal(continued?.messages.at(-1)?.text, "再来一次");
		await assert.doesNotReject(
			sessions.finishCopilotTurn(actor, lost.run, {
				status: "done",
				text: "晚到的定稿",
				activities: [],
				searches: [],
				proposal: null,
			}),
		);
		assert.equal(
			(await sessions.loadCopilotSession(actor, id))?.messages.length,
			continued?.messages.length,
			"已经按中断补记的回复，原来的进程写不进第二份",
		);
	} finally {
		release();
		holdStep();
	}
});

test("会话按账号隔离，提议只能确认一次，模块关闭拒绝存量读写", async () => {
	const owner = await actorFor(await account("session_owner", [ORG]));
	const other = await actorFor(await account("session_other", [ORG]));
	const started = await sessions.beginCopilotTurn(owner, {
		userText: `${"甲".repeat(199)}🌿`,
	});
	const id = started.session.id;
	const user = started.userMessageId;
	const operations = [
		{ kind: "create_list" as const, name: "合成清单", brief: "" },
	];
	const { items, digest } = await planCommands(owner, "copilot", operations);
	await sessions.finishCopilotTurn(owner, started.run, {
		status: "done",
		text: "请确认",
		activities: [],
		searches: [],
		proposal: { operations, previews: items, digest, ambiguous: [] },
	});
	const loaded = await sessions.loadCopilotSession(owner, id);
	const message = loaded?.messages.at(-1)?.id;
	assert.ok(message);
	const visible = (account: string) =>
		withReadSnapshot(
			{ account },
			async (client) =>
				(
					await client.query(
						"select id from copilot_message where session_id=$1",
						[id],
					)
				).rowCount,
		);
	assert.equal(await visible(owner.id), 2);
	assert.equal(await visible(other.id), 0);
	assert.deepEqual(await listedSessions(other), []);
	assert.equal(await sessions.loadCopilotSession(other, id), null);
	assert.equal(await sessions.deleteCopilotSession(other, id), false);
	await assert.rejects(
		sessions.beginCopilotTurn(other, {
			sessionId: id,
			userText: "不能写入",
		}),
	);
	const confirm = (actor: typeof owner, messageId: number) =>
		commitCopilotProposal(actor, {
			revision: 0,
			sessionId: id,
			messageId,
			operations,
			digest,
		});
	await assert.rejects(confirm(other, message), /操作不存在/);
	await assert.rejects(confirm(owner, user), /操作不存在/);
	const [first, second] = await Promise.all([
		confirm(owner, message),
		confirm(owner, message),
	]);
	assert.ok(first?.status === "committed");
	const { receipts, ...counts } = first.result;
	assert.deepEqual(counts, { applied: 1, skipped: 0, failed: 0 });
	assert.deepEqual(second, first, "重复确认拿到第一次的回执");
	const written = await pool.query<{ lists: number; audits: number }>(
		`select (select count(*)::int from sourcing_list where owner_id=$1) as lists,
			(select count(*)::int from audit_event where user_id=$1 and action='workspace-op' and channel='copilot') as audits`,
		[owner.id],
	);
	assert.deepEqual(written.rows, [{ lists: 1, audits: 1 }]);
	const saved = await sessions.loadCopilotSession(owner, id);
	assert.equal(saved?.title, "甲".repeat(199));
	assert.deepEqual(saved?.messages[1]?.proposal, {
		revision: 1,
		operations,
		previews: JSON.parse(JSON.stringify(items)),
		digest,
		ambiguous: [],
		committedOps: operations,
		committed: counts,
		receipts,
	});
	await withDeployment(
		resolveDeployment({ TALENT_EDITION: "search" }),
		async () => {
			assert.equal(await visible(owner.id), 0);
			assert.deepEqual(await listedSessions(owner), []);
			for (const run of [
				() => sessions.loadCopilotSession(owner, id),
				() => sessions.beginCopilotTurn(owner, { userText: "新建" }),
				() =>
					sessions.beginCopilotTurn(owner, {
						sessionId: id,
						userText: "测试",
					}),
				() => confirm(owner, message),
				() => sessions.deleteCopilotSession(owner, id),
			])
				await assert.rejects(run());
		},
	);
	assert.ok(await sessions.deleteCopilotSession(owner, id));
	assert.equal(
		(
			await pool.query("select id from copilot_message where session_id=$1", [
				id,
			])
		).rowCount,
		0,
	);
});

test("断开当前页面后，重新订阅的两个页面都能看到后续正文和持久化结果", async () => {
	const username = "cs.replay";
	await manageAccount({
		action: "create",
		orgs: [ORG],
		username,
		name: username,
		password: PASSWORD,
		poolAccess: "operate",
	});
	const cookie = await login(username);
	const actor = await actorFor(
		(await pool.query("select id from auth_user where username=$1", [username]))
			.rows[0].id,
	);
	const { id } = await createCopilotSession(actor, {
		title: "合成对话",
	});
	const reached = Promise.withResolvers<void>();
	const resume = Promise.withResolvers<void>();
	const release = answerCopilotStep(async (turn) => {
		if (!turn.replies.length) return [["list_sourcing_lists", {}]];
		reached.resolve();
		await resume.promise;
		return "重新连接后继续回复。";
	});
	try {
		const response = await streamRequest(cookie, {
			...turnInput([{ role: "user", text: "查看清单" }]),
			sessionId: id,
		});
		await reached.promise;
		await response.body?.cancel();
		assert.equal((await listedSessions(actor))[0]?.running, true);
		const subscribe = () =>
			handleCopilotStream(
				new Request(`${ORIGIN}/api/copilot?sessionId=${id}`, {
					headers: { host: "localhost:3100", cookie },
				}),
			);
		// 读到第一条才算订阅上了：赶在收尾时才接上的只会收到带着定稿的结束事件。
		const joined = async () => {
			const [peek, whole] = (await subscribe()).body?.tee() ?? [];
			await peek?.getReader().read();
			return { events: eventsOf(new Response(whole)) };
		};
		const readers = [(await joined()).events, (await joined()).events];
		resume.resolve();
		const [one, two] = await Promise.all(readers);
		assert.deepEqual(one, two);
		assert.deepEqual(
			one?.map((e) => e.type),
			["activity", "activity", "text", "settled"],
		);
		assert.equal(
			(await sessions.loadCopilotSession(actor, id))?.messages.at(-1)?.status,
			"done",
		);
	} finally {
		resume.resolve();
		release();
	}
});

test("并发提交只保留一对消息，恢复后可继续，跨搜索切换后仍关联全部链", async () => {
	const actor = await actorFor(await account("cs_chains", [ORG]));
	const spec = {
		kind: "spec" as const,
		spec: {
			conditions: [claim("合成")],
		},
	};
	const first = await createTurn(actor.id, spec, UI_ORIGIN);
	const second = await createTurn(actor.id, spec, UI_ORIGIN);
	const { id } = await createCopilotSession(actor, { title: "" });
	const start = (root: string) =>
		sessions.beginCopilotTurn(actor, {
			sessionId: id,
			userText: "合成问题",
			searchRootId: root,
		});
	const attempts = await Promise.allSettled([
		start(first.turnId),
		start(first.turnId),
	]);
	assert.equal(attempts.filter((a) => a.status === "fulfilled").length, 1);
	const conflict = attempts.find((a) => a.status === "rejected");
	assert.ok(conflict?.reason instanceof sessions.CopilotConflict);
	const pending = await sessions.loadCopilotSession(actor, id);
	assert.equal(pending?.messages.length, 1);
	assert.equal(pending?.running, true);
	assert.equal((await listedSessions(actor))[0]?.running, true);
	await assert.rejects(start(second.turnId), sessions.CopilotConflict);
	await pool.query(
		"update run set lease_until = now() - interval '1 second' where kind = 'copilot' and subject_id = $1",
		[id],
	);
	assert.equal((await listedSessions(actor))[0]?.running, false);
	const { run } = await start(second.turnId);
	assert.equal(
		await sessions.finishCopilotTurn(actor, run, {
			text: "已找到",
			status: "done",
			activities: [],
			searches: [],
			proposal: null,
		}),
		true,
	);
	assert.deepEqual(
		(await sessions.loadCopilotSession(actor, id))?.messages.map(
			(one) => one.status,
		),
		["done", "failed", "done", "done"],
		"没人收尾的那条回复在下一次开始时补记成没完成",
	);
	const last = await createTurn(actor.id, spec, UI_ORIGIN, second.turnId);
	const detail = await sessions.loadCopilotSession(actor, id);
	assert.equal(detail?.latestTurnId, last.turnId);
	assert.equal(detail?.searchRootId, second.turnId);
	assert.deepEqual(
		(await listHistory(actor, { size: 50 })).rows.map(historyKey),
		[`session:${id}`],
		"两条搜索都归在这段对话名下，不另占一行",
	);
});

type Asked = {
	status: string;
	total: number;
	unread: number;
	remaining: number;
	people: { personId: string; verification: { status: string } }[];
};

test("编译完成先通知画布；经历一段也没读成时照样交付，说清还有几人没读完，不当成没有人", async () => {
	const actor = await actorFor(await account("cs_degrade", [ORG]));
	const events: string[] = [];
	const restore = answerChat(() => {
		events.push("assess");
		return { items: [] };
	});
	const model = process.env.LLM_MODEL;
	assert.ok(model);
	try {
		process.env.LLM_MODEL = "synthetic-unavailable";
		const result = (await executeQuery(
			askSearch(),
			actor,
			"copilot",
			{ query: "推荐系统" },
			{
				zone: "workspace",
				artifact: (_, data) => events.push((data as { status: string }).status),
			},
		)) as Asked;
		assert.deepEqual(events.slice(0, 3), ["running", "ready", "assess"]);
		assert.equal(result.status, "ready");
		assert.partialDeepStrictEqual(result, {
			total: 0,
			unread: 2,
			remaining: 2,
			people: [],
		});
	} finally {
		restore();
		process.env.LLM_MODEL = model;
	}
});

test("核验到了时限就交付已确认的人：没读完的人计入未读，这一步不报错", async () => {
	const actor = await actorFor(await account("cs_budget", [VERIFY_ORG]));
	const blocked = Promise.withResolvers<void>();
	const restore = answerChat(async () => {
		await blocked.promise;
		return { elements: [] };
	});
	const progress: string[] = [];
	try {
		const started = performance.now();
		const result = (await executeQuery(
			askSearch(80),
			actor,
			"copilot",
			{ query: VERIFY_SKILL },
			{ zone: "workspace", progress: (label) => progress.push(label) },
		)) as Asked;
		assert.ok(performance.now() - started < 5_000);
		assert.partialDeepStrictEqual(result, {
			status: "ready",
			total: 0,
			unread: 5,
			people: [],
		});
		assert.equal(progress.at(-1), "核验候选人经历（0/5）");
	} finally {
		blocked.resolve();
		restore();
	}
});

test("只核验一趟：读完最前的一批就交付，只返回名单和未确认人数", async () => {
	const actor = await actorFor(await account("cs_rounds", [VERIFY_ORG]));
	let calls = 0;
	const restore = answerChat((_, prompt) => {
		calls++;
		const { segments } = JSON.parse(prompt) as { segments: { n: number }[] };
		return {
			elements: segments.map(({ n }, i) =>
				i < 3
					? { n, verdict: "fit", score: 90, quote: null, reason: "做过" }
					: {
							n,
							verdict: "unfit",
							score: null,
							quote: null,
							reason: "没有做过",
						},
			),
		};
	});
	const progress: string[] = [];
	const ask = async () =>
		(await executeQuery(
			askSearch(),
			actor,
			"copilot",
			{ query: VERIFY_SKILL, limit: 2 },
			{ zone: "workspace", progress: (label) => progress.push(label) },
		)) as Asked;
	const verifying = () =>
		progress.filter((label) => label.startsWith("核验候选人经历"));
	try {
		const result = await ask();
		assert.deepEqual(verifying(), [
			"核验候选人经历（0/5）",
			"核验候选人经历（5/5）",
		]);
		assert.equal(calls, 1, "五个人的经历都没有原文，一次读完");
		assert.ok(!("excluded" in result) && !("frontierUnread" in result));
		assert.partialDeepStrictEqual(result, {
			total: 3,
			unread: 0,
			remaining: 0,
		});
		assert.deepEqual(
			result.people.map((p) => p.verification.status),
			["fit", "fit"],
		);
		await ask();
		assert.equal(calls, 1, "已经读过的人不再读");
		assert.equal(verifying().length, 2);
	} finally {
		restore();
	}
});
