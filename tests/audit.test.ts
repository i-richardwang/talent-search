import assert from "node:assert/strict";
import { after, test } from "node:test";
import { eq } from "drizzle-orm";
import { parseQuery } from "#/capabilities/search/query-syntax";
import { SYSTEM_ORIGIN, UI_ORIGIN } from "#/kernel/audit";
import { OWNER, seed, setup, violates } from "./fixture";

const teardown = await setup();
after(teardown);

const { listAudit, recordAccount, recordPeople, recordView, auditPeople } =
	await import("#/platform/audit/audit");
const { createTurn, deleteSearch } = await import(
	"#/capabilities/search/turn-store"
);
const { db, pool } = await import("#/platform/db");
const { auditEvent } = await import("#/platform/db/schema");

const told = async (needle = "") =>
	(await listAudit(needle, 1)).rows.map((row) => [
		row.username,
		row.action,
		row.personId ?? row.text,
	]);

test("搜索和记录同一个事务写下：说的话或改完的条件；没写成的一轮不留痕，删掉搜索不带走它", async () => {
	const { turnId } = await createTurn(
		OWNER,
		{
			kind: "spec",
			spec: { conditions: parseQuery("算法") },
		},
		UI_ORIGIN,
	);
	await createTurn(
		OWNER,
		{ kind: "spec", spec: { conditions: parseQuery("产品经理") } },
		UI_ORIGIN,
		turnId,
	);
	await assert.rejects(
		createTurn(
			OWNER,
			{ kind: "sentence", text: "带团队" },
			UI_ORIGIN,
			"no-such-turn",
		),
	);
	await deleteSearch(OWNER, turnId);
	assert.deepEqual(await told(), [
		["synthetic.owner", "search", "产品经理"],
		["synthetic.owner", "search", "算法"],
	]);
});

test("用户操作和资料访问共享同一次批量访问，一次外部取数只在资料访问出现", async () => {
	await seed([
		{ personId: "synthetic-1", name: "合成甲", segments: [] },
		{ personId: "synthetic-2", name: "合成乙", segments: [] },
	]);
	const ids = ["synthetic-1", "synthetic-2", "synthetic-1"];
	await recordPeople(pool, {
		action: "view",
		userId: OWNER,
		personIds: ids.slice(0, 1),
		origin: UI_ORIGIN,
	});
	await recordPeople(pool, {
		action: "resume-download",
		userId: OWNER,
		personIds: ids,
		origin: UI_ORIGIN,
	});
	await recordPeople(pool, { action: "derive-read", personIds: ids });
	await recordPeople(pool, { action: "derive-read", personIds: [] });
	const ops = await listAudit("合成乙", 1);
	assert.deepEqual(
		ops.rows.map((r) => [r.action, r.people]),
		[["resume-download", 2]],
	);
	const access = await listAudit("synthetic-2", 1, "access");
	assert.deepEqual(
		access.rows.map((r) => [r.action, r.people]),
		[
			["derive-read", 2],
			["resume-download", 2],
		],
	);
	assert.equal(access.rows[1]?.id, ops.rows[0]?.id);
	assert.equal((await listAudit("外部解析服务", 1)).total, 0);
	assert.equal((await listAudit("外部解析服务", 1, "access")).total, 1);
	assert.ok(access.rows[0]);
	const details = await auditPeople(access.rows[0].id, 1);
	assert.deepEqual(
		details?.people.rows.map((p) => [p.personId, p.name]),
		[
			["synthetic-1", "合成甲"],
			["synthetic-2", "合成乙"],
		],
	);
	assert.deepEqual(await told("产品"), [
		["synthetic.owner", "search", "产品经理"],
	]);
	assert.equal((await listAudit("产品", 1, "access")).total, 0);
	assert.equal((await listAudit("", 1)).total, 4);
	assert.equal((await listAudit("", 1, "access")).total, 3);
});

test("大批次按事件计数，已移除档案可按编号定位并翻到最后一个人", async () => {
	const ids = Array.from({ length: 1000 }, (_, i) => `synthetic-removed-${i}`);
	await recordPeople(pool, { action: "derive-read", personIds: ids });
	const batch = await listAudit("synthetic-removed-999", 1, "access");
	assert.equal(batch.total, 1);
	assert.equal(batch.rows[0]?.people, 1000);
	assert.ok(batch.rows[0]);
	const detail = await auditPeople(batch.rows[0].id, 999);
	assert.equal(detail?.people.page, 20);
	assert.deepEqual(detail?.people.rows.at(-1), {
		personId: ids[999],
		name: null,
		empId: null,
	});
	assert.equal(await auditPeople(2147483647, 1), null);
});

test("一行只有一个对象：搜索带内容，查看和导出带人，管理账号带那个账号", async () => {
	for (const row of [
		{ action: "search" as const, personIds: ["synthetic-1"], text: "算法" },
		{ action: "search" as const },
		{ action: "view" as const, text: "算法" },
		{ action: "export" as const },
		{ action: "export" as const, personIds: [] },
		{
			action: "derive-read" as const,
			personIds: ["synthetic-1"],
			channel: null,
		},
		{ action: "view" as const, accountId: OWNER },
		{ action: "disable-account" as const, personIds: ["synthetic-1"] },
		{ action: "create-account" as const },
		{ action: "create-token" as const },
		{ action: "workspace-op" as const },
		{ action: "workspace-op" as const, text: "登记联系 1 人", personIds: [] },
		{
			action: "workspace-op" as const,
			text: "登记联系 1 人",
			accountId: OWNER,
		},
		// 除了外部解析服务领取经历，每条都要记下经由的入口。
		{
			action: "workspace-op" as const,
			text: "登记联系 1 人",
			channel: null,
		},
		{ action: "search" as const, text: "算法", channel: null },
		{ action: "request-derive" as const, channel: null },
		// 入口是命令行时：维护账号没有操作人，有账号负责的只能是导入候选人。
		{
			action: "create-account" as const,
			accountId: OWNER,
			channel: "system" as const,
		},
		{
			action: "view" as const,
			personIds: ["synthetic-1"],
			channel: "system" as const,
		},
		// 单份资源的查看要资源类型、编号与日期三样齐全。
		{
			action: "view" as const,
			personIds: ["synthetic-1"],
			resourceType: "person" as const,
			resourceId: "synthetic-1",
		},
		{
			action: "talent-add" as const,
			personIds: ["synthetic-1"],
			resourceType: "person" as const,
			resourceId: "synthetic-1",
			accessDay: "2026-12-01",
		},
	])
		await assert.rejects(
			db.insert(auditEvent).values({ userId: OWNER, channel: "ui", ...row }),
			violates("audit_event_actor_subject_v4"),
		);
	for (const row of [
		{ action: "search" as const, text: "算法", channel: "system" as const },
		{ action: "search" as const, text: "算法", channel: "ui" as const },
		{
			action: "derive-read" as const,
			personIds: ["synthetic-1"],
			channel: "ui" as const,
		},
	])
		await assert.rejects(
			db.insert(auditEvent).values({ userId: null, ...row }),
			violates("audit_event_actor_subject_v4"),
		);
	const [imported] = await db
		.insert(auditEvent)
		.values({
			userId: OWNER,
			action: "talent-add",
			personIds: ["synthetic-1"],
			channel: "system",
		})
		.returning({ id: auditEvent.id });
	assert.ok(imported, "命令行导入候选人记在负责的账号名下");
	await db.delete(auditEvent).where(eq(auditEvent.id, imported.id));
});

test("查看单份资源同一天只留一条；命令行维护账号没有操作人，记成命令行维护", async () => {
	const view = () =>
		recordView(pool, {
			userId: OWNER,
			action: "view",
			resource: { type: "person", id: "synthetic-day" },
			personIds: ["synthetic-day"],
			origin: UI_ORIGIN,
		});
	await view();
	await view();
	await recordView(pool, {
		userId: OWNER,
		action: "resume-preview",
		resource: { type: "resume-file", id: "synthetic-day" },
		personIds: ["synthetic-day"],
		origin: UI_ORIGIN,
	});
	const { rows } = await pool.query<{ action: string; n: number }>(
		`select action,count(*)::int as n from audit_event where resource_id='synthetic-day' group by action order by action`,
	);
	assert.deepEqual(rows, [
		{ action: "resume-preview", n: 1 },
		{ action: "view", n: 1 },
	]);
	await pool.query(
		"update audit_event set access_day=access_day-1, at=at-interval '1 day' where resource_id='synthetic-day' and action='view'",
	);
	await view();
	assert.equal(
		(
			await pool.query(
				"select 1 from audit_event where resource_id='synthetic-day' and action='view'",
			)
		).rowCount,
		2,
		"换了一天再看要另记一条",
	);

	await recordAccount(db, {
		userId: null,
		action: "disable-account",
		accountId: OWNER,
		origin: SYSTEM_ORIGIN,
	});
	const listed = await listAudit("命令行维护", 1);
	assert.deepEqual(
		listed.rows.map((r) => [r.name, r.username, r.action, r.channel]),
		[["命令行维护", "", "disable-account", "system"]],
	);
});

test("手动运行关联请求，只有解析可以登记已处理的段数", async () => {
	const [request] = await db
		.insert(auditEvent)
		.values({ userId: OWNER, action: "request-derive", channel: "ui" })
		.returning({ id: auditEvent.id });
	assert.ok(request);
	for (const [trigger, event] of [
		["admin", null],
		["schedule", request.id],
		[null, request.id],
		["unknown", null],
	] as const)
		await assert.rejects(
			pool.query(
				"insert into task_run(kind,trigger,request_event_id,run_id) values('review',$1,$2,'none')",
				[trigger, event],
			),
			{ constraint: "task_run_request_origin" },
		);
	for (const [kind, processed] of [
		["derive", -1],
		["sync", 0],
	] as const)
		await assert.rejects(
			pool.query(
				"insert into task_run(kind,trigger,processed,run_id) values($1,'cli',$2,'none')",
				[kind, processed],
			),
			{ constraint: "task_run_segment_count" },
		);
});

test("手动请求和入队原子提交，重复请求只有一条，运行可追溯到发起账号", async () => {
	const { PgBoss } = await import("pg-boss");
	const { enqueueManualTask, ensureTaskQueue, jobKey } = await import(
		"#/platform/jobs/queue"
	);
	const { runTask } = await import("#/agents/corpus/tasks");
	const { taskLog } = await import("#/capabilities/corpus/tasks");
	const schema = `${(await pool.query("select current_schema() as s")).rows[0].s}_jobs`;
	const boss = new PgBoss({
		connectionString: process.env.DATABASE_URL,
		schema,
		schedule: false,
		supervise: false,
	});
	try {
		await boss.start();
		await ensureTaskQueue(boss, "review");
		const request = () => enqueueManualTask(boss, OWNER, { kind: "review" });
		const queued = await Promise.all([request(), request()]);
		assert.deepEqual(queued.sort(), [false, true]);
		const [job] = await boss.fetch<{
			requestEventId: number;
			trigger: "admin";
		}>("review");
		assert.ok(job);
		const events = async () =>
			(await listAudit("", 1)).rows.filter(
				(r) => r.action === "request-review",
			);
		const pending = await events();
		assert.equal(pending.length, 1);
		assert.equal(pending[0]?.id, job.data.requestEventId);
		assert.equal(pending[0]?.runId, null);
		// 前一个正在跑：再来的手动请求排在后面，不丢；第三个和排着的那个合并。
		assert.equal(await request(), true);
		assert.equal(await request(), false);
		assert.equal((await events()).length, 2);
		// 外部交回结果后的运行另算一类，不被手动的和排班的挤掉。
		const send = (trigger: "result" | "schedule") =>
			boss.send("review", { trigger }, { singletonKey: jobKey({ trigger }) });
		assert.ok(await send("schedule"));
		assert.ok(await send("result"));
		assert.equal(await send("result"), null);
		const run = await runTask("review", job.data);
		assert.ok(run);
		const traced = (await events()).map((e) => [e.id, e.runId]);
		assert.deepEqual(
			traced.find(([id]) => id === job.data.requestEventId),
			[job.data.requestEventId, run.runId],
		);
		assert.equal(traced.filter(([, runId]) => runId === null).length, 1);
		assert.equal((await taskLog(run.runId))?.requestedBy, "合成账号");
		assert.equal(
			(await listAudit("", 1, "access")).rows.some(
				(r) => r.action === "request-review",
			),
			false,
		);
	} finally {
		await boss.stop();
		await pool.query(`drop schema if exists "${schema}" cascade`);
	}
});
