import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type {
	CopilotStreamEvent,
	CopilotTurnInput,
} from "#/kernel/workspace-ops";
import {
	account,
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

const { pool } = await import("#/platform/db");
const { actorOf } = await import("#/platform/auth/access");
const { poolAccessOf } = await import("#/kernel/auth");
const { resolveDeployment } = await import("#/kernel/modules");
const { withDeployment } = await import("#/platform/runtime/deployment");
const { executeQuery, queriesFor } = await import("#/capabilities/executor");
const { getSearchTurn } = await import("#/capabilities/search/turns");
const { askSearch } = await import("#/agents/search/ask");
const { workspaceQueries } = await import("#/agents/workspace/queries");
const { runCopilotTurn } = await import("#/agents/workspace/copilot");
const { handleCopilotStream } = await import("#/surfaces/http/copilot-sse");
const { handleAuth } = await import("#/platform/auth/auth");
const { manageAccount } = await import("#/capabilities/admin/accounts");
const { listRecent, loadThread } = await import(
	"#/capabilities/search/turn-store"
);

const OUTSIDE = "合成外部集团";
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

const turnInput = (
	messages: CopilotTurnInput["messages"],
	context: CopilotTurnInput["context"] = { page: "other" },
): CopilotTurnInput => ({ messages, context, today: "2026-12-16" });

test("整理助手替用户搜人：搜索理解只拿到需求本身，结果只给发起人、按发起人的范围读，令牌读名单先记访问", async () => {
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
		if (t.replies.length === 1)
			return [["ask_search", { query: "和搜索甲一样做推荐系统的人" }]];
		return "找到两位做推荐系统的人。";
	});
	const result = await runCopilotTurn(
		A,
		turnInput(
			[
				{ role: "user", text: "上次说的保密候选人很合适" },
				{ role: "assistant", text: "好的，记下了。" },
				{ role: "user", text: "再帮我找做推荐系统的人" },
			],
			{
				page: "person",
				personId: "CS-A1",
				personName: "搜索甲",
				selectedPeople: [{ personId: "CS-A2", name: "搜索乙" }],
			},
		),
	).finally(() => {
		stopStep();
		capture.stop();
	});

	assert.ok(seen[0]?.tools.includes("ask_search"));
	assert.match(seen[0]?.system ?? "", /ask_search 发起搜索/);
	assert.equal(result.searches.length, 1, "带人名的需求被拒，只发起了一次搜索");
	const [search] = result.searches;
	assert.ok(search);
	const asked = seen[1]?.replies[0] as {
		turnId: string;
		url: string;
		status: string;
		total: number;
		people: { personId: string }[];
	};
	assert.equal(asked.turnId, search.turnId);
	assert.equal(asked.url, `/s/${search.turnId}`);
	assert.equal(asked.status, "ready");
	assert.equal(asked.total, 2, "范围外的人不算进命中人数");
	assert.deepEqual(asked.people.map((p) => p.personId).sort(), [
		"CS-A1",
		"CS-A2",
	]);
	assert.match(
		JSON.stringify(seen[2]?.replies[1]),
		/搜索需求里不要带具体的人名/,
	);
	assert.equal((await listRecent(owner, 10)).rows.length, 1);

	assert.ok(capture.bodies.length > 0, "搜索理解确实被调用了");
	for (const body of capture.bodies) {
		for (const secret of WITHHELD)
			assert.ok(!body.includes(secret), `搜索理解收到了「${secret}」`);
		assert.doesNotMatch(body, /selectedPeople|personName|记下了/);
	}

	for (const stranger of [other, admin])
		await assert.rejects(
			executeQuery(getSearchTurn, await actorFor(stranger), "copilot", {
				turnId: search.turnId,
			}),
			/找不到这次搜索/,
			"别人的搜索读不到，管理员也一样",
		);

	const read = (await executeQuery(getSearchTurn, A, "copilot", {
		turnId: search.turnId,
	})) as { conditions: { label: string }[]; people: unknown[] };
	assert.ok(read.conditions.length > 0);
	assert.equal(read.people.length, 2);
	assert.deepEqual(await views(owner), [], "网页会话读搜索结果不单记访问");
	const token = await actorFor(owner, {
		kind: "token",
		tokenId: "synthetic",
		prefix: "ts_synthet",
		scope: "read",
	});
	await executeQuery(getSearchTurn, token, "mcp", { turnId: search.turnId });
	assert.deepEqual(await views(owner), [["CS-A1", "CS-A2"]]);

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
				!queriesFor(A, channel, { queries: workspaceQueries() }).some(
					(q) => q.toolName === "ask_search",
				),
			);
		await assert.rejects(
			executeQuery(askSearch(), A, "copilot", { query: "推荐系统" }),
			/AI 搜索还没开通/,
		);
		await runCopilotTurn(A, turnInput([{ role: "user", text: "找人" }]));
		assert.ok(!seen[0]?.tools.includes("ask_search"));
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
			{ signal: stopping.signal, progress: () => stopping.abort() },
		),
	);
	const [stopped] = (await listRecent(owner, 1)).rows;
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
		.map(
			(frame) => JSON.parse(frame.slice("data: ".length)) as CopilotStreamEvent,
		);

test("整理助手流式入口：模块关闭不存在，未登录、无权与跨源被拒；按顺序推进度、正文与结果，停止即中止", async () => {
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
		["activity", "activity", "text", "text", "result"],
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
	assert.deepEqual(events.at(-1), {
		type: "result",
		result: { reply: "你目前有这些清单。", proposal: null, searches: [] },
	});

	let reached = () => {};
	const asked = new Promise<void>((resolve) => {
		reached = resolve;
	});
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	const holdStep = answerCopilotStep(async () => {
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
		assert.deepEqual(await reading, [], "停止后不再推送任何结果");
	} finally {
		release();
		holdStep();
	}
});
