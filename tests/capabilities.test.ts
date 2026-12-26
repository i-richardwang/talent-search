import assert from "node:assert/strict";
import { after, test } from "node:test";
import { z } from "zod";
import type { AnyQuery } from "#/capabilities/registry";
import type { PoolAccess } from "#/kernel/auth";
import { type DeploymentConfig, resolveDeployment } from "#/kernel/modules";
import { TrustZoneViolation } from "#/kernel/trust-zones";
import { OWNER, seed, setup } from "./fixture";

const stop = await setup();
after(stop);

const { pool } = await import("#/platform/db");
const { withDeployment } = await import("#/platform/runtime/deployment");
const { actorOf } = await import("#/platform/auth/access");
const { authenticateApiToken, createApiToken } = await import(
	"#/platform/auth/api-tokens"
);
const { COMMANDS } = await import("#/capabilities/catalog");
const { defineCommand } = await import("#/capabilities/registry");
const {
	executeQuery,
	operationsSchemaFor,
	proposeSchemaFor,
	queriesFor,
	queryInput,
	runCommand,
} = await import("#/capabilities/executor");
const { findPeople, getPersonProfile, personPage } = await import(
	"#/capabilities/people/queries"
);
const { discoverCatalog, searchTalent } = await import(
	"#/capabilities/search/queries"
);
const { getSourcingList } = await import("#/capabilities/sourcing/queries");
const { listCandidates } = await import("#/capabilities/pool/queries");

const EDITIONS = {
	"search+mcp": resolveDeployment({
		TALENT_EDITION: "search",
		TALENT_MODULES: "+mcp",
	}),
	"sourcing+copilot": resolveDeployment({
		TALENT_EDITION: "sourcing",
		TALENT_MODULES: "+copilot",
	}),
	"pool+copilot": resolveDeployment({ TALENT_MODULES: "pool,copilot" }),
	workbench: resolveDeployment({ TALENT_EDITION: "workbench" }),
} satisfies Record<string, DeploymentConfig>;

const READS = [
	"find_people",
	"get_person_profile",
	"search_talent",
	"discover_catalog",
	"list_recent_searches",
	"get_search_turn",
];
const LIST_READS = ["list_sourcing_lists", "get_sourcing_list"];
const LIST_OPS = [
	"create_list",
	"list_update",
	"list_upsert_member",
	"list_add_people",
	"list_remove_member",
	"list_set_status",
];
const POOL_OPS = ["record_touch", "revise_touch", "set_owner"];
const LIST_DRAFTS = ["list_upsert_member", "list_remove_member"];
const POOL_DRAFTS = ["record_touch", "set_owner"];

const sessionOf = (poolAccess: PoolAccess) =>
	actorOf(
		{
			id: OWNER,
			name: "合成账号",
			username: "synthetic.owner",
			role: null,
			poolAccess,
		},
		{ kind: "session" },
	);

const tokenOf = (scope: "read" | "operate") =>
	actorOf(
		{
			id: OWNER,
			name: "合成账号",
			username: "synthetic.owner",
			role: null,
			poolAccess: "operate",
		},
		{ kind: "token", tokenId: "synthetic", prefix: "ts_synthet", scope },
	);

/** 从投射出的 JSON Schema 里读出命令种类，确认外部看到的结构本身就不含不可用的命令。 */
function kindsIn(schema: unknown): string[] {
	const text = JSON.stringify(schema ?? null);
	const kinds = [...text.matchAll(/"kind":\{"type":"string","const":"(\w+)"/g)];
	return [...new Set(kinds.map((m) => m[1] ?? ""))].sort();
}

function surfaceOf(poolAccess: PoolAccess) {
	const actor = sessionOf(poolAccess);
	const ops = operationsSchemaFor(actor, "mcp");
	const propose = proposeSchemaFor(actor);
	const json = propose ? z.toJSONSchema(propose) : null;
	const properties = (json as { properties?: Record<string, unknown> } | null)
		?.properties;
	const options = (
		properties?.rows as
			| { items: { anyOf: { properties: Record<string, unknown> }[] } }
			| undefined
	)?.items.anyOf;
	return {
		copilotTools: queriesFor(actor, "copilot", { zone: "workspace" }).map(
			(q) => q.toolName,
		),
		mcpTools: queriesFor(actor, "mcp", { zone: "workspace" }).map(
			(q) => q.toolName,
		),
		mcpOps: ops ? kindsIn(z.toJSONSchema(ops)) : [],
		copilotOps: kindsIn(options?.map((o) => o.properties.op)),
		copilotDrafts: kindsIn(options?.map((o) => o.properties.draft)),
		proposeText: JSON.stringify(json),
	};
}

const sorted = (...lists: string[][]) => lists.flat().sort();

type Surface = Omit<ReturnType<typeof surfaceOf>, "proposeText">;

const everyAccess = (surface: Surface): Record<PoolAccess, Surface> => ({
	operate: surface,
	read: surface,
	none: surface,
});

test("各部署形态与账号档位只投射能做的查询和命令，结构里不出现关闭模块的字段", () => {
	const expected: Record<keyof typeof EDITIONS, Record<PoolAccess, Surface>> = {
		"search+mcp": everyAccess({
			copilotTools: [],
			mcpTools: READS,
			mcpOps: [],
			copilotOps: [],
			copilotDrafts: [],
		}),
		"sourcing+copilot": everyAccess({
			copilotTools: [...READS, ...LIST_READS],
			mcpTools: [],
			mcpOps: [],
			copilotOps: sorted(LIST_OPS),
			copilotDrafts: sorted(LIST_DRAFTS),
		}),
		"pool+copilot": {
			operate: {
				copilotTools: [
					...READS,
					"list_candidates",
					"list_follow_ups",
					"list_assignees",
				],
				mcpTools: [],
				mcpOps: [],
				copilotOps: sorted(POOL_OPS),
				copilotDrafts: sorted(POOL_DRAFTS),
			},
			read: {
				copilotTools: [...READS, "list_candidates"],
				mcpTools: [],
				mcpOps: [],
				copilotOps: [],
				copilotDrafts: [],
			},
			none: {
				copilotTools: READS,
				mcpTools: [],
				mcpOps: [],
				copilotOps: [],
				copilotDrafts: [],
			},
		},
		workbench: {
			operate: {
				copilotTools: [
					...READS,
					...LIST_READS,
					"list_candidates",
					"list_follow_ups",
					"list_assignees",
				],
				mcpTools: [
					...READS,
					...LIST_READS,
					"list_candidates",
					"list_follow_ups",
					"list_assignees",
				],
				mcpOps: sorted(LIST_OPS, POOL_OPS),
				copilotOps: sorted(LIST_OPS, POOL_OPS),
				copilotDrafts: sorted(LIST_DRAFTS, POOL_DRAFTS),
			},
			read: {
				copilotTools: [...READS, ...LIST_READS, "list_candidates"],
				mcpTools: [...READS, ...LIST_READS, "list_candidates"],
				mcpOps: sorted(LIST_OPS),
				copilotOps: sorted(LIST_OPS),
				copilotDrafts: sorted(LIST_DRAFTS),
			},
			none: {
				copilotTools: [...READS, ...LIST_READS],
				mcpTools: [...READS, ...LIST_READS],
				mcpOps: sorted(LIST_OPS),
				copilotOps: sorted(LIST_OPS),
				copilotDrafts: sorted(LIST_DRAFTS),
			},
		},
	};
	for (const [edition, config] of Object.entries(EDITIONS))
		withDeployment(config, () => {
			for (const access of ["operate", "read", "none"] as const) {
				const { proposeText, ...surface } = surfaceOf(access);
				assert.deepEqual(
					surface,
					expected[edition as keyof typeof EDITIONS][access],
					`${edition} · ${access}`,
				);
				assert.doesNotMatch(
					proposeText,
					/confirmTakeover|"confirm"|delete_/,
					`${edition} · ${access}：助手结构不能替用户确认接管或表达删除`,
				);
				if (!surface.copilotOps.includes("record_touch"))
					assert.doesNotMatch(proposeText, /takeover|touchId|touch"/);
			}
		});
});

test("清单成员筛选只在能看外部人才库时带求职意向与跟进日期", () => {
	const fieldsOf = (config: DeploymentConfig, access: PoolAccess) =>
		withDeployment(config, () => {
			const actor = sessionOf(access);
			return Object.keys(queryInput(getSourcingList, actor).shape).sort();
		});
	const base = ["listId", "page", "q", "stage"];
	assert.deepEqual(fieldsOf(EDITIONS["sourcing+copilot"], "operate"), base);
	assert.deepEqual(fieldsOf(EDITIONS.workbench, "none"), base);
	assert.deepEqual(
		fieldsOf(EDITIONS.workbench, "read"),
		sorted(base, ["intent", "follow"]),
	);
});

test("删除类命令只在界面上逐条执行，类型与运行时都拦住助手和外部入口", async () => {
	for (const command of Object.values(COMMANDS))
		if (command.effect !== "mutate")
			assert.deepEqual(command.channels, ["ui"], command.kind);
	defineCommand({
		kind: "delete_list",
		label: "删除清单",
		module: "sourcing",
		ability: "list:write",
		effect: "destructive",
		// @ts-expect-error 删除类命令不能投射到外部入口
		channels: ["ui", "mcp"],
		input: z.object({}),
		execute: async () => ({
			status: "applied",
			target: "",
			diff: [],
			message: "",
			people: [],
			result: null,
		}),
	});
	await withDeployment(EDITIONS.workbench, async () => {
		for (const channel of ["copilot", "mcp"] as const)
			await assert.rejects(
				// @ts-expect-error 单条提交入口只面向页面；运行期同样拒绝其他通道
				runCommand(sessionOf("operate"), channel, {
					kind: "delete_list",
					listId: "00000000-0000-4000-8000-000000000000",
				}),
				/只能在页面上逐条确认/,
			);
		await assert.rejects(
			runCommand(tokenOf("read"), "ui", {
				kind: "delete_source",
				sourceId: "synthetic",
			}),
			/只能查看/,
		);
	});
});

test("只读能力按声明写审计：令牌拿到名单先记访问，读详情每次都记，搜索记下检索词", async () => {
	await seed([
		{
			personId: "CAP-E1",
			name: "能力员工甲",
			segments: [{ title: "合成能力工程师", months: 24 }],
		},
	]);
	const events = async (action: string) =>
		(
			await pool.query<{ text: string | null; person_ids: string[] | null }>(
				"select text,person_ids from audit_event where user_id=$1 and action=$2 order by id",
				[OWNER, action],
			)
		).rows;
	await withDeployment(EDITIONS.workbench, async () => {
		const session = sessionOf("operate");
		const issued = await createApiToken(OWNER, {
			name: "合成只读令牌",
			scope: "read",
			expiresInDays: 30,
		});
		const token = await authenticateApiToken(issued.token);
		assert.ok(token);
		await executeQuery(
			findPeople,
			session,
			"copilot",
			{ q: "能力员工" },
			{ zone: "workspace" },
		);
		assert.deepEqual(await events("view"), []);
		await executeQuery(
			findPeople,
			token,
			"mcp",
			{ q: "能力员工" },
			{ zone: "workspace" },
		);
		await executeQuery(
			findPeople,
			token,
			"mcp",
			{ q: "查无此人" },
			{ zone: "workspace" },
		);
		assert.deepEqual(await events("view"), [
			{ text: null, person_ids: ["CAP-E1"] },
		]);
		await executeQuery(
			getPersonProfile,
			session,
			"copilot",
			{
				personId: "CAP-E1",
			},
			{ zone: "workspace" },
		);
		assert.equal((await events("view")).length, 2);
		const found = await executeQuery(
			searchTalent,
			token,
			"mcp",
			{
				what: ["能力"],
			},
			{ zone: "workspace" },
		);
		assert.equal(found.total, 1);
		assert.deepEqual(await events("search"), [
			{ text: "能力", person_ids: null },
		]);
		assert.deepEqual((await events("view")).at(-1)?.person_ids, ["CAP-E1"]);
		await assert.rejects(
			executeQuery(
				listCandidates,
				sessionOf("none"),
				"mcp",
				{},
				{ zone: "workspace" },
			),
			/需要外部人才库查看权限/,
		);
		assert.equal((await events("view")).length, 3);

		const page = await executeQuery(personPage, session, "ui", {
			personId: "CAP-E1",
		});
		assert.equal(page?.person.personId, "CAP-E1");
		assert.deepEqual(page?.lists, { members: [], matches: [] });
		assert.deepEqual((await events("view")).at(-1)?.person_ids, ["CAP-E1"]);
		assert.equal(
			await executeQuery(personPage, session, "ui", { personId: "CAP-NONE" }),
			null,
		);
		assert.equal((await events("view")).length, 4, "找不到人不记访问");
		for (const channel of ["copilot", "mcp"] as const)
			await assert.rejects(
				executeQuery(
					personPage,
					session,
					channel,
					{ personId: "CAP-E1" },
					{ zone: "workspace" },
				),
				/只能在页面上/,
			);
		assert.equal(
			queriesFor(session, "copilot", { zone: "workspace" }).some(
				(q) => q.id === personPage.id,
			),
			false,
		);
	});
});

test("模型所在的信任区只拿得到它能承接的工具：blind 区只有目录分布，人员资料一律拒绝", async () => {
	await withDeployment(EDITIONS.workbench, async () => {
		const actor = sessionOf("operate");
		const blind = queriesFor(actor, "copilot", { zone: "blind" });
		assert.deepEqual(
			blind.map((q) => q.toolName),
			["discover_catalog"],
		);
		assert.ok(blind.every((q) => q.privacy === "blind"));
		const workspace = queriesFor(actor, "copilot", { zone: "workspace" });
		assert.deepEqual(
			workspace.map((q) => q.toolName),
			queriesFor(actor, "copilot", { zone: "workspace" }).map(
				(q) => q.toolName,
			),
		);
		assert.ok(
			workspace.some((q) => q.toolName === "find_people") &&
				workspace.some((q) => q.toolName === "discover_catalog"),
		);

		const personal: [AnyQuery, unknown][] = [
			[findPeople, { q: "张" }],
			[getPersonProfile, { personId: "CAP-E1" }],
			[searchTalent, { what: ["能力"] }],
		];
		for (const [query, input] of personal)
			await assert.rejects(
				executeQuery(query, actor, "copilot", input, { zone: "blind" }),
				TrustZoneViolation,
			);
		const overview = await executeQuery(
			discoverCatalog,
			actor,
			"copilot",
			{},
			{ zone: "blind" },
		);
		assert.equal(overview.kind, "overview");
		const levels = await executeQuery(
			discoverCatalog,
			actor,
			"mcp",
			{
				relation: "person",
				column: "education",
			},
			{ zone: "workspace" },
		);
		assert.equal(levels.kind, "values");
		const unknown = await executeQuery(
			discoverCatalog,
			actor,
			"mcp",
			{
				relation: "nowhere",
			},
			{ zone: "workspace" },
		);
		assert.equal(unknown.kind, "problem");
	});
});

test("交给调用方的错误：业务拒绝与参数错误原样，数据库异常只留通用说明", async (t) => {
	const { failureMessage, publicError, GENERIC_FAILURE } = await import(
		"#/capabilities/errors"
	);
	const { DomainError } = await import("#/kernel/errors");
	t.mock.method(console, "error", () => {});
	const refusal = new DomainError("仅清单创建人可以删除清单");
	assert.equal(publicError(refusal), refusal);
	const invalid = z.object({ name: z.string() }).safeParse({});
	assert.ok(!invalid.success);
	assert.equal(publicError(invalid.error), invalid.error);
	assert.match(failureMessage(invalid.error), /^参数不正确：name /);

	const database = await pool
		.query("insert into audit_event (action) values ('synthetic-action')")
		.then(
			() => null,
			(error: unknown) => error,
		);
	assert.ok(database instanceof Error);
	assert.match(database.message, /audit_event/);
	for (const leaked of [database, new Error("内部状态：synthetic_table")]) {
		const shown = publicError(leaked);
		assert.equal(shown.message, GENERIC_FAILURE);
		assert.equal(failureMessage(leaked), GENERIC_FAILURE);
		assert.doesNotMatch(String(shown.stack), /audit_event|synthetic_table/);
	}
});
