import assert from "node:assert/strict";
import { createServer } from "node:http";
import { Writable } from "node:stream";
import { text } from "node:stream/consumers";
import { after, type TestContext, test } from "node:test";
import {
	Client,
	StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import { sql } from "drizzle-orm";
import { UI_ORIGIN } from "#/kernel/audit";
import { abilitiesOf } from "#/kernel/auth";
import { activeDimKeys, parsePicked } from "#/kernel/dimensions";
import {
	ALL_MODULES,
	type DeploymentConfig,
	EDITION_MANIFEST,
	type Edition,
	resolveDeployment,
} from "#/kernel/modules";
import { sanitizeFilters } from "#/kernel/search/params";
import { TRUE } from "#/kernel/search/predicate";
import type { QueryCondition, SearchSpec } from "#/kernel/search/query";
import type { Listing } from "#/kernel/search/result";
import { PUBLIC_RANGE } from "#/kernel/visibility";
import {
	account,
	addExternalCandidate,
	answerCopilotStep,
	type CopilotTurn,
	ORG,
	OWNER,
	seed,
	setup,
} from "./fixture";
import { listing } from "./listing";

const stop = await setup();
after(stop);

const { pool } = await import("#/platform/db");
const { catalogSchema } = await import("#/platform/db/catalog-schema");
const { withCorpusSnapshot, withReadSnapshot } = await import(
	"#/platform/db/snapshot"
);
const { checkSchemaReady, schemaReadyProblem } = await import(
	"#/platform/db/migrations"
);
const { catalogText } = await import("#/platform/db/catalog");
const searchApi = await import("#/capabilities/search/search");
const { search, searchAs } = listing(searchApi);
const { readSearchTurn } = await import("#/capabilities/search/turns");
const { actorOf } = await import("#/platform/auth/access");
const { createApiToken } = await import("#/platform/auth/api-tokens");
const { listAudit } = await import("#/platform/audit/audit");
const { peoplePage, personDetail } = await import("#/capabilities/people/data");
const { discover } = await import("#/capabilities/search/discover");
const { followUps } = await import("#/capabilities/pool/follow-ups");
const { systemPrompt } = await import("#/agents/search/understand");
const { withDeployment } = await import("#/platform/runtime/deployment");
const { addTouch } = await import("#/capabilities/pool/person-touches");
const { parseWhereToPredicate } = await import("#/platform/db/sandbox");
const { changeList, listLists } = await import("#/capabilities/sourcing/lists");
const { createTurn } = await import("#/capabilities/search/turn-store");
const { runCopilotTurn } = await import("#/agents/workspace/copilot");
const { handleWorkspaceMcp } = await import("#/surfaces/mcp/workspace-http");
const {
	commitCommands,
	describeQuery,
	executeQuery,
	planCommands,
	queriesFor,
} = await import("#/capabilities/executor");
const { Route: resumeRoute } = await import("#/routes/api/resumes/$source");
const { Route: pendingRoute } = await import(
	"#/routes/api/resumes/pending.$task"
);

const SEARCH = EDITION_MANIFEST.search.modules;
const SEARCH_MCP = resolveDeployment({
	TALENT_EDITION: "search",
	TALENT_MODULES: "+mcp",
});
const SOURCING_COPILOT = resolveDeployment({
	TALENT_EDITION: "sourcing",
	TALENT_MODULES: "+copilot",
});
const POOL_COPILOT = resolveDeployment({
	TALENT_MODULES: "pool,copilot",
});
const ORIGIN = "http://127.0.0.1";
const TOUCH = { touched: "2026-12-01", intent: "开放可聊" as const, notes: "" };

const EVERYONE: QueryCondition = {
	id: "everyone",
	label: "所有人",
	mode: "must",
	from: "person",
	predicate: TRUE,
};
const TOUCHED: QueryCondition = {
	id: "touched",
	label: "联系过的人",
	mode: "must",
	from: "person",
	predicate: { kind: "exists", relation: "touch", where: TRUE },
};
const TOUCHED_WHERE =
	"exists (select 1 from touch t where t.person_id = p.person_id)";
const HISTORY: SearchSpec = { conditions: [EVERYONE, TOUCHED] };

const inEdition = <T>(
	config: DeploymentConfig | Edition,
	fn: () => Promise<T>,
): Promise<T> => withDeployment(config, fn);

const idsOf = (outcome: Listing) =>
	outcome.results.map((r) => r.person.personId).sort();

await seed([
	{
		personId: "MOD-E1",
		name: "模块员工甲",
		curLevel: "P6",
		segments: [{ title: "合成研发工程师", months: 24 }],
	},
	{
		personId: "MOD-E2",
		name: "模块员工丙",
		curLevel: "P5",
		segments: [{ title: "合成测试工程师", months: 12 }],
	},
]);
await addExternalCandidate({
	personId: "MOD-X1",
	name: "模块候选乙",
	range: PUBLIC_RANGE,
	addedBy: OWNER,
});
await addTouch(OWNER, "MOD-X1", TOUCH);
const { list } = await changeList(OWNER, {
	kind: "create_list",
	name: "模块共享清单",
	root: null,
	visibility: "org",
	orgPath: ORG,
	members: [{ personId: "MOD-E1" }, { personId: "MOD-X1" }],
});
await pool.query(
	"insert into audit_event(action,user_id,person_ids,channel) values('view',$1,$2,'ui')",
	[OWNER, ["MOD-X1"]],
);
await pool.query(
	"insert into search_turn(id,owner_id,root_turn_id,raw_text,spec,trace) values($1,$2,$1,$3,$4,'[]')",
	["mod-history", OWNER, "找联系过的人", HISTORY],
);

/** 只读角色在全部范围与本人范围下各看到多少外部人才库与清单数据。 */
async function poolRows() {
	const schema = sql.identifier(catalogSchema());
	const tables = await withReadSnapshot("all", async (c) => {
		const { rows } = await c.query<Record<string, number>>(
			`select (select count(*) from person_touch)::int as touches,
			 (select count(*) from person_owner)::int as owners,
			 (select count(*) from profile_source where source_kind<>'hris')::int as external,
			 (select count(*) from person where person_id='MOD-X1')::int as person,
			 (select count(*) from experience where person_id='MOD-X1')::int as segments,
			 (select count(*) from scope_member where person_id='MOD-X1')::int as members,
			 (select count(*) from sourcing_list)::int as lists`,
		);
		return rows[0];
	});
	const views = await withCorpusSnapshot("all", async (store) => {
		const { rows } = await store.execute<Record<string, number>>(
			sql`select (select count(*) from ${schema}.touch)::int as "catalogTouches",
			 (select count(*) from ${schema}.person where person_id='MOD-X1')::int as "catalogPerson",
			 (select count(*) from ${schema}.experience where person_id='MOD-X1')::int as "catalogSegments"`,
		);
		return rows[0];
	});
	const mine = await withReadSnapshot({ account: OWNER }, async (c) => {
		const { rows } = await c.query<Record<string, number>>(
			`select (select count(*) from person_card where name like '模块%')::int as cards,
			 (select count(*) from sourcing_list)::int as "myLists"`,
		);
		return rows[0];
	});
	return { ...tables, ...views, ...mine };
}

test("纯净寻才：外部人才库与清单在读路径与目录里都读不到，全部范围也不例外", async () => {
	const full = await poolRows();
	assert.deepEqual(full, {
		touches: 1,
		owners: 1,
		external: 1,
		person: 1,
		segments: 1,
		members: 1,
		lists: 1,
		catalogTouches: 1,
		catalogPerson: 1,
		catalogSegments: 1,
		cards: 3,
		myLists: 1,
	});
	const wide = await searchAs(OWNER, { conditions: [EVERYONE] });
	assert.deepEqual(idsOf(wide), ["MOD-E1", "MOD-E2", "MOD-X1"]);
	assert.ok(wide.facets.talentType.length > 0);

	await inEdition("search", async () => {
		assert.deepEqual(await poolRows(), {
			touches: 0,
			owners: 0,
			external: 0,
			person: 0,
			segments: 0,
			members: 0,
			lists: 0,
			catalogTouches: 0,
			catalogPerson: 0,
			catalogSegments: 0,
			cards: 2,
			myLists: 0,
		});
		const outcome = await searchAs(OWNER, {
			conditions: [EVERYONE],
		});
		assert.deepEqual(idsOf(outcome), ["MOD-E1", "MOD-E2"]);
		assert.deepEqual(outcome.facets.talentType, []);
		assert.deepEqual(outcome.facets.touchIntent, []);
		assert.ok(outcome.facets.level.length > 0);
		for (const scope of [{ account: OWNER }, "all" as const])
			assert.deepEqual(
				(await peoplePage(scope, "模块", 1)).rows.map((r) => r.personId),
				["MOD-E1", "MOD-E2"],
			);
		assert.equal(await personDetail({ account: OWNER }, "MOD-X1"), null);
		const employee = await personDetail({ account: OWNER }, "MOD-E1");
		assert.ok(employee);
		assert.deepEqual(
			[employee.owner.id, employee.sources, employee.touches],
			[null, [], []],
		);

		const overview = await discover({ account: OWNER }, {});
		assert.ok(overview.kind === "overview");
		assert.deepEqual(
			overview.relations.map((r) => r.name),
			["person", "experience", "education", "rating", "status", "scale"],
		);
		for (const input of [
			{ relation: "touch", column: "intent" },
			{ relation: "person", column: "touch_intent" },
		])
			assert.equal((await discover({ account: OWNER }, input)).kind, "problem");

		const audit = await listAudit("模块候选乙", 1, "access");
		assert.deepEqual(
			audit.rows.map((r) => r.personName),
			["模块候选乙"],
			"审计回看仍能解出停用模块里的人名",
		);
	});
});

test("模型写的条件只认启用模块的目录；引用停用模块的报出是哪个模块", async () => {
	const person = { from: "person" } as const;
	await inEdition("search", async () => {
		for (const where of [
			TOUCHED_WHERE,
			"p.touch_intent = '开放可聊'",
			"exists (select 1 from interview iv where iv.person_id = p.person_id)",
		]) {
			const result = await parseWhereToPredicate(where, {}, person);
			assert.ok(!result.ok, where);
			assert.equal(result.disabledModule, "pool", where);
			assert.match(result.problem, /当前版本没有开放「外部人才库与跟进」/);
		}
		const unknown = await parseWhereToPredicate(
			"exists (select 1 from crm c)",
			{},
			person,
		);
		assert.ok(!unknown.ok && unknown.disabledModule === undefined);
		assert.equal(
			(await parseWhereToPredicate("p.level_band = 'P6'", {}, person)).ok,
			true,
		);
		assert.equal(
			(await parseWhereToPredicate(TOUCHED_WHERE, {}, person, ALL_MODULES)).ok,
			true,
		);
	});

	assert.doesNotMatch(
		catalogText(SEARCH),
		/touch|interview|talent_type|next_follow_up_at/,
	);
	assert.match(catalogText(ALL_MODULES), /touch（联系记录/);
	const boundary =
		"本库仅包含在职员工档案与履历，不含外部候选人、联系记录或历史面试评价";
	assert.ok(systemPrompt(SEARCH).includes(boundary));
	assert.doesNotMatch(
		systemPrompt(SEARCH).replace(boundary, ""),
		/touch|interview|联系记录|历史面评/,
	);
	assert.ok(!systemPrompt(ALL_MODULES).includes(boundary));
	assert.equal(systemPrompt(SEARCH), systemPrompt(SEARCH));

	assert.equal(activeDimKeys(SEARCH).includes("talentType"), false);
	const picked = {
		talentType: ["外部候选人"],
		touchIntent: ["开放可聊"],
		touchRecency: ["一周内"],
		level: ["P6"],
	};
	assert.deepEqual(parsePicked(picked, SEARCH), { level: ["P6"] });
	assert.deepEqual(sanitizeFilters(picked, SEARCH), { level: ["P6"] });
	assert.deepEqual(parsePicked(picked, ALL_MODULES), picked);
});

test("历史搜索带了联系条件：纯净寻才里提示去掉再找，切回工作台照常出结果", async () => {
	assert.deepEqual(idsOf(await search(HISTORY, "mod-history")), ["MOD-X1"]);
	await inEdition("search", async () => {
		const outcome = await searchApi.search(HISTORY, "mod-history");
		assert.deepEqual(outcome, {
			order: "unlisted",
			reason: { kind: "disabledConditions", ids: [TOUCHED.id] },
		});
		const owner = actorOf(
			{
				id: OWNER,
				name: "合成账号",
				username: "synthetic.owner",
				role: null,
				poolAccess: "operate",
			},
			{ kind: "session" },
		);
		const read = await readSearchTurn(owner, "mod-history", 10);
		assert.equal("total" in read, false);
		assert.equal("people" in read, false);
		assert.ok("problem" in read);
		assert.match(read.problem, /未开放的数据/);
		const revised: SearchSpec = {
			conditions: [EVERYONE, { ...TOUCHED, off: "user" }],
		};
		const { turnId } = await createTurn(
			OWNER,
			{ kind: "spec", spec: revised },
			UI_ORIGIN,
			"mod-history",
		);
		assert.deepEqual(idsOf(await search(revised, "mod-history")), [
			"MOD-E1",
			"MOD-E2",
		]);
		await assert.rejects(
			createTurn(OWNER, { kind: "spec", spec: HISTORY }, UI_ORIGIN, turnId),
			/搜索条件「联系过的人」不能执行：当前版本没有开放/,
		);
	});
	assert.deepEqual(idsOf(await search(HISTORY, "mod-history")), ["MOD-X1"]);
});

test("未开放的模块从写入口到接口都关着", async () => {
	const resumes = resumeRoute.options.server?.handlers;
	const pendings = pendingRoute.options.server?.handlers;
	assert.ok(resumes && typeof resumes !== "function");
	assert.ok(pendings && typeof pendings !== "function");
	const { GET: original } = resumes;
	const { GET: pending } = pendings;
	assert.ok(typeof original === "function" && typeof pending === "function");
	const ctx = {
		context: undefined,
		request: new Request(ORIGIN),
		next: () => assert.fail("模块未开放时应直接 404"),
	};
	await inEdition("search", async () => {
		await assert.rejects(
			changeList(OWNER, {
				kind: "list_add_people",
				listId: list,
				people: ["MOD-E2"],
			}),
			/当前版本没有开放「寻访协作」/,
		);
		await assert.rejects(
			addTouch(OWNER, "MOD-X1", TOUCH),
			/当前版本没有开放「外部人才库与跟进」/,
		);
		await assert.rejects(
			createApiToken(OWNER, { name: "读", scope: "read", expiresInDays: 30 }),
			/当前版本没有开放「个人工作台 MCP」/,
		);
		const mcp = await handleWorkspaceMcp(
			new Request(`${ORIGIN}/api/mcp/workspace`, { method: "POST" }),
		);
		assert.equal(mcp.status, 404);
		const responses = [
			await original({
				...ctx,
				params: { source: "synthetic" },
				pathname: "/api/resumes/$source",
			}),
			await pending({
				...ctx,
				params: { task: "synthetic" },
				pathname: "/api/resumes/pending/$task",
			}),
		];
		for (const response of responses) {
			assert.ok(response instanceof Response);
			assert.equal(response.status, 404);
		}
	});
});

test("内部寻访不开外部人才库：账号上保留的只读档不再挡清单协作，数据库与代码判断一致", async () => {
	const reader = await account("mod_reader", [ORG]);
	await pool.query(
		"update auth_user set external_pool_access='read' where id=$1",
		[reader],
	);
	const editable = async () =>
		(await listLists(reader)).find((l) => l.id === list)?.canEditMembers;
	const stored = { role: null, poolAccess: "read" } as const;

	assert.equal(abilitiesOf(stored, ALL_MODULES)["list:collaborate"], false);
	assert.equal(await editable(), false);
	await assert.rejects(
		changeList(reader, {
			kind: "list_add_people",
			listId: list,
			people: ["MOD-E2"],
		}),
		/只读账号无法修改共享清单成员/,
	);
	await inEdition("sourcing", async () => {
		assert.equal(
			abilitiesOf(stored, EDITION_MANIFEST.sourcing.modules)[
				"list:collaborate"
			],
			true,
		);
		assert.equal(await editable(), true);
		const { added } = await changeList(reader, {
			kind: "list_add_people",
			listId: list,
			people: ["MOD-E2"],
		});
		assert.equal(added, 1);
	});
});

async function serve(t: TestContext, config: DeploymentConfig) {
	const http = createServer(async (req, res) => {
		const headers = new Headers();
		for (const [name, value] of Object.entries(req.headers))
			if (value !== undefined) headers.set(name, String(value));
		const request = new Request(new URL(req.url ?? "/", "http://localhost"), {
			method: req.method,
			headers,
			body: req.method === "POST" ? await text(req) : undefined,
		});
		const response = await withDeployment(config, () =>
			handleWorkspaceMcp(request),
		);
		res.writeHead(response.status, Object.fromEntries(response.headers));
		if (response.body) await response.body.pipeTo(Writable.toWeb(res));
		else res.end();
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

test("纯净寻才加 MCP：只有查人与搜索，不签发可写令牌", async (t) => {
	const token = await inEdition(SEARCH_MCP, async () => {
		await assert.rejects(
			createApiToken(OWNER, {
				name: "写",
				scope: "operate",
				expiresInDays: 30,
			}),
			/只能签发查看令牌/,
		);
		return (
			await createApiToken(OWNER, {
				name: "读",
				scope: "read",
				expiresInDays: 30,
			})
		).token;
	});
	const client = new Client({ name: "synthetic-agent", version: "1" });
	t.after(() => client.close());
	await client.connect(
		new StreamableHTTPClientTransport(await serve(t, SEARCH_MCP), {
			requestInit: { headers: { authorization: `Bearer ${token}` } },
		}),
	);
	const listed = await client.listTools();
	assert.deepEqual(listed.tools.map((tool) => tool.name).sort(), [
		"ask_search",
		"discover_catalog",
		"find_people",
		"get_person_profile",
		"get_search_turn",
		"list_recent_searches",
		"search_talent",
	]);
	for (const tool of listed.tools)
		assert.doesNotMatch(
			tool.description ?? "",
			/跟进|求职意向|联系记录|面试记录|寻访清单|所在清单|保护期/,
			`${tool.name} 描述不应暴露未启用模块`,
		);
	const result = await client.callTool({
		name: "find_people",
		arguments: { q: "模块" },
	});
	assert.ok(!result.isError);
	const { people } = result.structuredContent as {
		people: Record<string, unknown>[];
	};
	assert.deepEqual(people.map((p) => p.personId).sort(), ["MOD-E1", "MOD-E2"]);
	for (const person of people)
		for (const hidden of [
			"talentType",
			"ownerName",
			"touchIntent",
			"nextFollowUpAt",
		])
			assert.equal(hidden in person, false, `find_people 不应返回 ${hidden}`);
	const profile = await client.callTool({
		name: "get_person_profile",
		arguments: { personId: "MOD-E1" },
	});
	assert.ok(!profile.isError);
	const detail = profile.structuredContent as Record<string, unknown>;
	for (const hidden of [
		"talentType",
		"owner",
		"interviews",
		"touches",
		"lists",
	])
		assert.equal(
			hidden in detail,
			false,
			`get_person_profile 不应返回 ${hidden}`,
		);
});

test("内部寻访加AI 助手：只查人和清单、只整理清单操作", async () => {
	await inEdition(SOURCING_COPILOT, async () => {
		const actor = actorOf(
			{
				id: OWNER,
				name: "合成账号",
				username: "synthetic.owner",
				role: null,
				poolAccess: "operate",
			},
			{ kind: "session" },
		);
		const reads = [
			"find_people",
			"get_person_profile",
			"search_talent",
			"discover_catalog",
			"list_recent_searches",
			"get_search_turn",
			"list_sourcing_lists",
			"get_sourcing_list",
		];
		const tools = queriesFor(actor, "copilot", { zone: "workspace" });
		assert.deepEqual(
			tools.map((tool) => tool.toolName),
			reads,
		);
		for (const tool of tools)
			assert.doesNotMatch(
				describeQuery(tool, actor, "copilot"),
				/跟进|求职意向|联系记录|面试记录|保护期|touchId/,
				`${tool.toolName} 描述不应暴露未启用的外部人才库`,
			);
		const listTool = tools.find(
			(tool) => tool.toolName === "get_sourcing_list",
		);
		assert.ok(listTool);
		const listPayload = (await executeQuery(
			listTool,
			actor,
			"copilot",
			{
				listId: list,
			},
			{ zone: "workspace" },
		)) as { members: Record<string, unknown>[] };
		assert.deepEqual(listPayload.members.map((m) => m.personId).sort(), [
			"MOD-E1",
			"MOD-E2",
		]);
		for (const hidden of ["ownerName", "touchIntent", "lastTouchedAt"])
			assert.equal(
				hidden in (listPayload.members[0] ?? {}),
				false,
				`get_sourcing_list 不应返回 ${hidden}`,
			);
		const {
			items: [preview],
		} = await planCommands(actor, "ui", [
			{ kind: "record_touch", personId: "MOD-X1", touch: TOUCH },
		]);
		assert.equal(preview?.status, "blocked");

		const seen: CopilotTurn[] = [];
		const stopStep = answerCopilotStep((turn) => {
			seen.push(turn);
			return "好的。";
		});
		try {
			await runCopilotTurn(actor, {
				messages: [{ role: "user", text: "把模块员工甲加进清单" }],
				context: { page: "other" },
				today: "2026-12-16",
			});
		} finally {
			stopStep();
		}
		const [turn] = seen;
		assert.ok(turn);
		assert.deepEqual(
			turn.tools.sort(),
			[
				...reads.filter((name) => name !== "search_talent"),
				"ask_search",
				"propose_operations",
			].sort(),
		);
		assert.match(turn.system, /create_list/);
		assert.match(turn.system, /查清人、清单和搜索/);
		assert.doesNotMatch(
			turn.system,
			/record_touch|set_owner|touchId|外部候选人|needs_confirm/,
		);
	});
	await inEdition("search", () =>
		assert.rejects(
			runCopilotTurn(
				actorOf(
					{
						id: OWNER,
						name: "合成账号",
						username: "synthetic.owner",
						role: null,
						poolAccess: "operate",
					},
					{ kind: "session" },
				),
				{
					messages: [{ role: "user", text: "随便问问" }],
					context: { page: "other" },
					today: "2026-12-16",
				},
			),
			/当前版本没有开放「站内 AI 助手」/,
		),
	);
});

test("关闭寻访清单只开外部人才库与助手：跟进不读清单、工具隐藏清单、提交操作集中拦住清单写入", async () => {
	await inEdition(POOL_COPILOT, async () => {
		const board = await followUps(OWNER, {
			view: "owned",
			page: 1,
			today: "2026-12-16",
		});
		assert.equal(board.table.rows.length, 1);
		assert.deepEqual(board.table.rows[0]?.lists, []);

		const actor = actorOf(
			{
				id: OWNER,
				name: "合成账号",
				username: "synthetic.owner",
				role: null,
				poolAccess: "operate",
			},
			{ kind: "session" },
		);
		const tools = queriesFor(actor, "copilot", { zone: "workspace" });
		const followTool = tools.find(
			(tool) => tool.toolName === "list_follow_ups",
		);
		assert.ok(followTool);
		assert.doesNotMatch(
			describeQuery(followTool, actor, "copilot"),
			/所在清单|寻访清单/,
		);
		const followPayload = (await executeQuery(
			followTool,
			actor,
			"copilot",
			{
				view: "owned",
				today: "2026-12-16",
			},
			{ zone: "workspace" },
		)) as { people: Record<string, unknown>[] };
		assert.equal(followPayload.people.length, 1);
		assert.equal("lists" in (followPayload.people[0] ?? {}), false);

		const outcome = await commitCommands(actor, "ui", [
			{ kind: "create_list", name: "不该建成的清单", visibility: "private" },
		]);
		assert.ok(outcome.status === "committed");
		const receipt = outcome.result;
		assert.equal(receipt.applied, 0);
		assert.equal(receipt.failed, 1);
		assert.match(
			receipt.receipts[0]?.message ?? "",
			/当前版本没有开放「寻访协作」/,
		);
	});
});

test("视图缺少模块门控时，启动校验立即拒绝而非静默放行", async () => {
	const client = await pool.connect();
	try {
		await client.query("begin");
		const { rows } = await client.query<{ schema: string }>(
			"select current_schema() as schema",
		);
		const own = rows[0]?.schema;
		assert.ok(own);
		const catalog = catalogSchema();
		const target = { schema: own, catalog };
		assert.equal(
			schemaReadyProblem(await checkSchemaReady(client, target)),
			null,
		);
		const quoted = `"${catalog.replaceAll('"', '""')}"`;
		await client.query(`drop view ${quoted}.touch`);
		await client.query(
			`create view ${quoted}.touch as select person_id from person_touch`,
		);
		assert.match(
			schemaReadyProblem(await checkSchemaReady(client, target)) ?? "",
			new RegExp(
				`${catalog}\\.touch.*缺少模块门控.*docs/DATABASE-UPGRADE\\.md`,
			),
		);
		await client.query("rollback");
	} finally {
		client.release();
	}
});

test("仅开外部人才库与 MCP 时，只读账号不能签发可写令牌，可操作账号仍可签发", async () => {
	const poolMcp = resolveDeployment({ TALENT_MODULES: "pool,mcp" });
	const reader = await account("mod_pool_reader", [ORG]);
	await pool.query(
		"update auth_user set external_pool_access='read' where id=$1",
		[reader],
	);
	await inEdition(poolMcp, async () => {
		await assert.rejects(
			createApiToken(reader, {
				name: "不该签出的写令牌",
				scope: "operate",
				expiresInDays: 30,
			}),
			/当前账号没有可维护的权限，只能签发查看令牌/,
		);
		const readToken = await createApiToken(reader, {
			name: "只读查看",
			scope: "read",
			expiresInDays: 30,
		});
		assert.equal(readToken.summary.scope, "read");
		const operateToken = await createApiToken(OWNER, {
			name: "维护外部库",
			scope: "operate",
			expiresInDays: 30,
		});
		assert.equal(operateToken.summary.scope, "operate");
	});
});
