import assert from "node:assert/strict";
import { createServer } from "node:http";
import { Writable } from "node:stream";
import { text } from "node:stream/consumers";
import { after, type TestContext, test } from "node:test";
import {
	Client,
	StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import { PUBLIC_RANGE } from "#/kernel/visibility";
import { account, addExternalCandidate, ORG, seed, setup } from "./fixture";

const stop = await setup();
after(stop);
const { pool } = await import("#/platform/db");
const { Route } = await import("#/routes/api/mcp/workspace");
const { createApiToken, revokeApiToken } = await import(
	"#/platform/auth/api-tokens"
);

const TECH_ORG = `${ORG}>研发部`;
const SALES_ORG = `${ORG}>销售部`;
const READ_TOOLS = [
	"ask_search",
	"discover_catalog",
	"find_people",
	"get_person_profile",
	"get_search_turn",
	"get_sourcing_list",
	"list_recent_searches",
	"list_sourcing_lists",
	"search_talent",
];
const POOL_READ_TOOLS = ["list_candidates"];
const FOLLOW_TOOLS = ["list_follow_ups"];
const OPERATE_TOOLS = ["list_assignees", ...FOLLOW_TOOLS];
const WRITE_TOOLS = ["commit_operations", "preview_operations"];

async function serve(t: TestContext) {
	const http = createServer(async (req, res) => {
		try {
			const url = new URL(req.url ?? "/", "http://localhost");
			const handlers = Route.options.server?.handlers;
			assert.ok(handlers && typeof handlers !== "function");
			const handler =
				req.method === "GET"
					? handlers.GET
					: req.method === "DELETE"
						? handlers.DELETE
						: handlers.POST;
			assert.ok(typeof handler === "function");
			const headers = new Headers();
			for (const [name, value] of Object.entries(req.headers))
				if (value !== undefined) headers.set(name, String(value));
			const request = new Request(url, {
				method: req.method,
				headers,
				body: req.method === "POST" ? await text(req) : undefined,
			});
			const response = await handler({
				request,
				params: {},
			} as Parameters<typeof handler>[0]);
			assert.ok(response instanceof Response);
			res.writeHead(response.status, Object.fromEntries(response.headers));
			if (response.body) await response.body.pipeTo(Writable.toWeb(res));
			else res.end();
		} catch (error) {
			res.writeHead(500).end(String(error));
		}
	});
	await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
	t.after(() => {
		http.closeAllConnections();
		http.close();
	});
	const address = http.address();
	assert.ok(address && typeof address === "object");
	const origin = `http://127.0.0.1:${address.port}`;
	process.env.BETTER_AUTH_URL = origin;
	return new URL("/api/mcp/workspace", origin);
}

async function connect(t: TestContext, url: URL, token: string) {
	const client = new Client({ name: "synthetic-agent", version: "1" });
	t.after(() => client.close());
	await client.connect(
		new StreamableHTTPClientTransport(url, {
			requestInit: { headers: { authorization: `Bearer ${token}` } },
		}),
	);
	return client;
}

async function call(
	client: Client,
	name: string,
	args: Record<string, unknown>,
) {
	const result = await client.callTool({ name, arguments: args });
	const block = result.content[0];
	assert.ok(block?.type === "text");
	assert.ok(!result.isError, block.text);
	assert.deepEqual(result.structuredContent, JSON.parse(block.text));
	return JSON.parse(block.text);
}

async function refused(client: Client, name: string, args: unknown) {
	return client
		.callTool({ name, arguments: args as Record<string, unknown> })
		.then(
			(result) => result.isError === true,
			() => true,
		);
}

async function events(userId: string, action: string) {
	const { rows } = await pool.query<{
		text: string | null;
		person_ids: string[] | null;
	}>(
		"select text,person_ids from audit_event where user_id=$1 and action=$2 order by id",
		[userId, action],
	);
	return rows;
}

async function token(
	userId: string,
	scope: "read" | "operate",
): Promise<string> {
	return (
		await createApiToken(userId, {
			name: `${userId}-${scope}`,
			scope,
			expiresInDays: 30,
		})
	).token;
}

test("外部个人助手凭本人令牌连工作台：按能力裁剪、先审计再返回、数据范围与本人一致", async (t) => {
	const opA = await account("mcp_a", [ORG]);
	const coe = await account("mcp_coe", [ORG]);
	const tech = await account("mcp_tech", [TECH_ORG]);
	await pool.query("update auth_user set name='顾问甲' where id=$1", [opA]);
	await pool.query(
		"update auth_user set external_pool_access='none' where id=$1",
		[coe],
	);
	await seed([
		{
			personId: "MCP-EMP-T",
			name: "研发员工",
			org: TECH_ORG,
			segments: [{ title: "合成算法工程师", months: 24 }],
		},
		{
			personId: "MCP-EMP-S",
			name: "销售员工",
			org: SALES_ORG,
			segments: [{ title: "合成销售工程师", months: 24 }],
		},
	]);
	await addExternalCandidate({
		personId: "MCP-X1",
		name: "外部候选甲",
		range: PUBLIC_RANGE,
		addedBy: opA,
	});
	const url = await serve(t);
	const reader = await connect(t, url, await token(opA, "read"));
	const operator = await connect(t, url, await token(opA, "operate"));
	const coeClient = await connect(t, url, await token(coe, "operate"));
	const techClient = await connect(t, url, await token(tech, "read"));

	const listedTools = (await reader.listTools()).tools;
	const askTool = listedTools.find((tool) => tool.name === "ask_search");
	const findTool = listedTools.find((tool) => tool.name === "find_people");
	assert.equal(askTool?.annotations?.readOnlyHint, false);
	assert.equal(askTool?.annotations?.destructiveHint, false);
	assert.equal(findTool?.annotations?.readOnlyHint, true);
	const names = async (client: Client) =>
		(await client.listTools()).tools.map((tool) => tool.name).sort();
	assert.deepEqual(
		await names(reader),
		[...READ_TOOLS, ...POOL_READ_TOOLS, ...FOLLOW_TOOLS].sort(),
		"只读令牌看得到自己的跟进，拿不到可转交的同事名单",
	);
	assert.equal(await refused(reader, "list_assignees", {}), true);
	assert.deepEqual(
		await names(operator),
		[
			...READ_TOOLS,
			...POOL_READ_TOOLS,
			...OPERATE_TOOLS,
			...WRITE_TOOLS,
		].sort(),
	);
	assert.deepEqual(
		await names(coeClient),
		[...READ_TOOLS, ...WRITE_TOOLS].sort(),
	);
	const touch = { touched: "2026-12-01", notes: "合成沟通" };
	const ops = [{ kind: "record_touch", personId: "MCP-X1", touch }];
	assert.equal(
		await refused(reader, "commit_operations", { operations: ops }),
		true,
	);
	assert.equal(
		await refused(reader, "preview_operations", { operations: ops }),
		true,
	);
	assert.equal(await refused(coeClient, "list_follow_ups", {}), true);
	assert.equal(await refused(coeClient, "list_candidates", {}), true);

	const poolBefore = await call(reader, "list_candidates", {
		owner: "unassigned",
		intent: "未触达",
	});
	assert.equal(poolBefore.total, 1);
	assert.ok(!("pendingImports" in poolBefore), "只读令牌看不到待处理的导入");
	assert.deepEqual(
		poolBefore.candidates.map((p: { personId: string }) => p.personId),
		["MCP-X1"],
	);
	assert.deepEqual(await events(opA, "view"), [
		{ text: null, person_ids: ["MCP-X1"] },
	]);

	assert.deepEqual(
		(await call(reader, "find_people", { q: "查无此人" })).people,
		[],
	);
	assert.equal((await events(opA, "view")).length, 1);
	const found = await call(reader, "find_people", { q: "外部候选" });
	assert.deepEqual(
		found.people.map((p: { personId: string }) => p.personId),
		["MCP-X1"],
	);
	assert.equal(found.people[0].role, "合成外企 · 资深研发工程师");
	assert.deepEqual(await events(opA, "view"), [
		{ text: null, person_ids: ["MCP-X1"] },
		{ text: null, person_ids: ["MCP-X1"] },
	]);
	assert.deepEqual(
		(await call(coeClient, "find_people", { q: "外部候选" })).people,
		[],
	);
	assert.deepEqual(await events(coe, "view"), []);

	const profile = await call(reader, "get_person_profile", {
		personId: "MCP-X1",
	});
	assert.equal(profile.person.name, "外部候选甲");
	assert.equal(profile.timeline[0].company, "合成外企");
	assert.ok(!("sources" in profile));
	assert.equal((await events(opA, "view")).length, 3);
	assert.equal(
		await refused(coeClient, "get_person_profile", { personId: "MCP-X1" }),
		true,
	);
	assert.deepEqual(await events(coe, "view"), []);

	const searched = await call(reader, "search_talent", { what: ["工程师"] });
	assert.equal(searched.total, 2);
	assert.deepEqual(
		searched.people.map((p: { personId: string }) => p.personId).sort(),
		["MCP-EMP-S", "MCP-EMP-T"],
	);
	assert.ok(searched.people[0].evidence.length > 0);
	assert.deepEqual(await events(opA, "search"), [
		{ text: "工程师", person_ids: null },
	]);
	assert.deepEqual((await events(opA, "view")).at(-1)?.person_ids?.sort(), [
		"MCP-EMP-S",
		"MCP-EMP-T",
	]);
	const techSearch = await call(techClient, "search_talent", {
		what: ["工程师"],
	});
	assert.deepEqual(
		techSearch.people.map((p: { personId: string }) => p.personId),
		["MCP-EMP-T"],
	);
	assert.equal(await refused(reader, "search_talent", { what: [] }), true);
	assert.equal(
		await refused(reader, "search_talent", {
			company: ["合成公司"],
			minMonths: 12,
		}),
		true,
		"只说了多久、没说做什么：不能悄悄不管时长",
	);
	const { rows: turns } = await pool.query("select id from search_turn");
	assert.deepEqual(turns, []);

	const preview = await call(operator, "preview_operations", {
		operations: [
			{ kind: "record_touch", personId: "MCP-X1", touch },
			{
				kind: "create_list",
				name: "合成算法储备",
				members: [{ personId: "MCP-EMP-T", stage: "跟进中" }],
			},
		],
	});
	assert.deepEqual(
		preview.items.map((i: { status: string }) => i.status),
		["ready", "ready"],
	);
	assert.match(preview.digest, /^[0-9a-f]{64}$/);
	const viewsBefore = (await events(opA, "view")).length;
	const committed = await call(operator, "commit_operations", {
		operations: [
			{ kind: "record_touch", personId: "MCP-X1", touch },
			{
				kind: "create_list",
				name: "合成算法储备",
				members: [{ personId: "MCP-EMP-T", stage: "跟进中" }],
			},
		],
	});
	assert.equal(committed.applied, 2);
	const [written] = await events(opA, "workspace-op");
	assert.equal(written?.text, "登记联系 1 人；新建清单「合成算法储备」");
	assert.deepEqual(written?.person_ids, ["MCP-X1", "MCP-EMP-T"]);
	assert.deepEqual(
		(
			await pool.query(
				`select a.channel, k.scope from audit_event a join api_token k on k.id=a.token_id
				 where a.user_id=$1 and a.action='workspace-op'`,
				[opA],
			)
		).rows,
		[{ channel: "mcp", scope: "operate" }],
		"写入记下经由的入口和所用令牌",
	);
	const listId = committed.receipts[1].listId;

	const lists = await call(reader, "list_sourcing_lists", {});
	assert.deepEqual(
		lists.lists.map((l: { listId: string; members: number }) => [
			l.listId,
			l.members,
		]),
		[[listId, 1]],
	);
	const board = await call(reader, "get_sourcing_list", { listId });
	assert.deepEqual(
		board.members.map((m: { personId: string; stage: string }) => [
			m.personId,
			m.stage,
		]),
		[["MCP-EMP-T", "跟进中"]],
	);
	const follow = await call(reader, "list_follow_ups", { view: "owned" });
	assert.deepEqual(
		follow.people.map((p: { personId: string }) => p.personId),
		["MCP-X1"],
	);
	assert.deepEqual(
		(await events(opA, "view")).slice(viewsBefore).map((e) => e.person_ids),
		[["MCP-EMP-T"], ["MCP-X1"]],
	);
	const assignees = (await call(operator, "list_assignees", {})).people.map(
		(p: { id: string }) => p.id,
	);
	assert.ok(assignees.includes(opA) && assignees.includes(tech));
	assert.ok(!assignees.includes(coe));
	assert.equal(
		await refused(techClient, "get_sourcing_list", { listId }),
		true,
	);

	const opB = await account("mcp_b", [ORG]);
	const rival = await connect(t, url, await token(opB, "operate"));
	const claim = [
		{ kind: "set_owner", mutation: { action: "claim", personId: "MCP-X1" } },
	];
	const ownerOf = async () =>
		(
			await pool.query<{ owner_id: string }>(
				"select owner_id from person_owner where person_id='MCP-X1'",
			)
		).rows[0]?.owner_id;
	const selfConfirmed = [
		{
			kind: "set_owner",
			mutation: { action: "claim", personId: "MCP-X1", confirmTakeover: true },
		},
	];
	assert.equal(
		(await call(rival, "preview_operations", { operations: selfConfirmed }))
			.items[0].status,
		"needs_confirm",
		"外部助手自己填的确认不算数",
	);
	const refusedClaim = await call(rival, "preview_operations", {
		operations: [
			{
				kind: "set_owner",
				mutation: { action: "claim", personId: "MCP-EMP-T" },
			},
		],
	});
	assert.equal(refusedClaim.items[0].status, "blocked");
	assert.deepEqual(
		(await events(opB, "view")).at(-1)?.person_ids,
		["MCP-EMP-T"],
		"被拒绝的预检也露出了这个人，照样记访问",
	);
	const takeover = await call(rival, "preview_operations", {
		operations: claim,
	});
	assert.equal(takeover.items[0].status, "needs_confirm");
	assert.match(takeover.items[0].warning, /顾问甲 正处于近期跟进保护期/);
	const { message: asked, ...unconfirmed } = await call(
		rival,
		"commit_operations",
		{ operations: claim },
	);
	assert.deepEqual(
		unconfirmed,
		{ needsConfirm: true, ...takeover },
		"没带预检摘要时不接管，带回最新的预检",
	);
	assert.match(asked, /没有执行/);
	const { message: changed, ...drifted } = await call(
		rival,
		"commit_operations",
		{ operations: claim, digest: "0".repeat(64) },
	);
	assert.deepEqual(
		drifted,
		{ drifted: true, ...takeover },
		"摘要对不上整批不执行",
	);
	assert.match(changed, /有变化/);
	assert.equal(await ownerOf(), opA);
	const approved = {
		operations: claim,
		digest: takeover.digest,
		idempotencyKey: "合成重试键",
	};
	const confirmed = await call(rival, "commit_operations", approved);
	assert.equal(confirmed.applied, 1);
	assert.equal(await ownerOf(), opB);
	assert.deepEqual(
		await call(rival, "commit_operations", approved),
		confirmed,
		"断线重试拿到第一次的回执",
	);
	assert.equal(
		await refused(rival, "commit_operations", {
			operations: [
				{
					kind: "set_owner",
					mutation: { action: "release", personId: "MCP-X1" },
				},
			],
			idempotencyKey: approved.idempotencyKey,
		}),
		true,
		"同一个键不能用在别的操作上",
	);
	assert.deepEqual(
		await call(operator, "commit_operations", {
			operations: [{ kind: "create_list", name: "同键各算各的" }],
			idempotencyKey: approved.idempotencyKey,
		}).then(({ applied }) => applied),
		1,
		"别的账号用同样的键互不影响",
	);
});

test("工作台入口的 HTTP 防线：Host、跨源、令牌、请求体上限与吊销即时生效", async (t) => {
	const user = await account("mcp_http", [ORG]);
	const url = await serve(t);
	const issued = await createApiToken(user, {
		name: "HTTP 校验",
		scope: "read",
		expiresInDays: 30,
	});
	const bearer = { authorization: `Bearer ${issued.token}` };
	const post = (headers: Record<string, string>, body = "{}") =>
		fetch(url, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				accept: "application/json, text/event-stream",
				...headers,
			},
			body,
		});

	const missing = await post({});
	assert.equal(missing.status, 401);
	assert.equal(
		missing.headers.get("www-authenticate"),
		'Bearer realm="talent-search-workspace"',
	);
	assert.equal((await post({ authorization: "Bearer ts_forged" })).status, 401);
	assert.equal(
		(await post({ authorization: `Basic ${issued.token}` })).status,
		401,
	);
	assert.equal(
		(await post({ ...bearer, origin: "https://other.invalid" })).status,
		403,
	);
	assert.equal(
		(await fetch(url, { headers: { ...bearer, host: "other.invalid" } }))
			.status,
		403,
	);
	assert.equal(
		(await post(bearer, JSON.stringify({ padding: "x".repeat(130 * 1024) })))
			.status,
		413,
	);
	assert.equal((await fetch(url, { headers: bearer })).status, 405);
	const client = await connect(t, url, issued.token);
	assert.ok((await client.listTools()).tools.length > 0);
	await revokeApiToken(user, issued.summary.id);
	assert.equal((await post(bearer)).status, 401);
});
