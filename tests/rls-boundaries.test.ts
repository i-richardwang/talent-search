import assert from "node:assert/strict";
import { after, test } from "node:test";
import { ALL_MODULES, type DeploymentConfig } from "#/kernel/modules";
import { account, ORG, setup } from "./fixture";

const teardown = await setup();
after(teardown);

const { pool } = await import("#/platform/db");
const { withReadSnapshot } = await import("#/platform/db/snapshot");
const { withDeployment } = await import("#/platform/runtime/deployment");

const alice = await account("rls-alice", [ORG]);
const bob = await account("rls-bob", [ORG]);
const adminActive = await account("rls-admin-active", [ORG]);
const adminBanned = await account("rls-admin-banned", [ORG]);

await pool.query("update auth_user set role='admin' where id in ($1, $2)", [
	adminActive,
	adminBanned,
]);
await pool.query("update auth_user set banned=true where id=$1", [adminBanned]);

const configWith = (
	over: Partial<DeploymentConfig["modules"]> = {},
): DeploymentConfig => ({
	edition: "custom",
	instanceName: "",
	modules: { ...ALL_MODULES, ...over },
});

test("operation_commit：跨账号与 scope='*' 均不可见，仅本人可读", async () => {
	await pool.query(
		`insert into operation_commit(idempotency_key, actor_id, ops_hash, receipts)
		 values ($1, $2, 'hash-a', '[]'::jsonb), ($3, $4, 'hash-b', '[]'::jsonb)`,
		["idem-alice", alice, "idem-bob", bob],
	);

	const keysFor = (scope: Parameters<typeof withReadSnapshot>[0]) =>
		withReadSnapshot(scope, async (c) => {
			const { rows } = await c.query<{ idempotency_key: string }>(
				"select idempotency_key from operation_commit order by idempotency_key",
			);
			return rows.map((r) => r.idempotency_key);
		});

	assert.deepEqual(await keysFor({ account: alice }), ["idem-alice"]);
	assert.deepEqual(await keysFor({ account: bob }), ["idem-bob"]);
	assert.deepEqual(await keysFor({ account: adminActive }), []);
	assert.deepEqual(await keysFor("all"), []);
});

test("copilot_session / copilot_message：scope='*' 返回 0 行，仅本人且 copilot 开启时可读", async () => {
	const {
		rows: [sessA],
	} = await pool.query<{ id: string }>(
		"insert into copilot_session(owner_id, title) values ($1, '甲对话') returning id",
		[alice],
	);
	const {
		rows: [sessB],
	} = await pool.query<{ id: string }>(
		"insert into copilot_session(owner_id, title) values ($1, '乙对话') returning id",
		[bob],
	);
	assert.ok(sessA && sessB);
	await pool.query(
		`insert into copilot_message(session_id, role, text, status)
		 values ($1, 'user', '甲的消息', 'done'), ($2, 'user', '乙的消息', 'done')`,
		[sessA.id, sessB.id],
	);

	const readPair = (scope: Parameters<typeof withReadSnapshot>[0]) =>
		withReadSnapshot(scope, async (c) => {
			const sessions = await c.query<{ id: string }>(
				"select id from copilot_session order by id",
			);
			const messages = await c.query<{ session_id: string; text: string }>(
				"select session_id, text from copilot_message order by id",
			);
			return {
				sessions: sessions.rows.map((r) => r.id),
				messages: messages.rows.map((r) => r.text),
			};
		});

	await withDeployment(configWith({ copilot: true }), async () => {
		assert.deepEqual(await readPair({ account: alice }), {
			sessions: [sessA.id],
			messages: ["甲的消息"],
		});
		assert.deepEqual(await readPair({ account: bob }), {
			sessions: [sessB.id],
			messages: ["乙的消息"],
		});
		assert.deepEqual(await readPair({ account: adminActive }), {
			sessions: [],
			messages: [],
		});
		assert.deepEqual(await readPair("all"), {
			sessions: [],
			messages: [],
		});
	});

	await withDeployment(configWith({ copilot: false }), async () => {
		assert.deepEqual(await readPair({ account: alice }), {
			sessions: [],
			messages: [],
		});
		assert.deepEqual(await readPair("all"), {
			sessions: [],
			messages: [],
		});
	});
});

test("conclusion：talent_reader 屏蔽 resume_parse，但可正常读取非 resume_parse 结论", async () => {
	await pool.query(
		`insert into conclusion(kind, fn_version, input_key, output, failed, model)
		 values
		   ('resume_parse', 'v1', 'file-secret-1', '{"name":"合成机密"}'::jsonb, false, 'fake-resume'),
		   ('assess', 'v1', 'crit:seg-1', '{"verdict":"fit","score":90,"quote":null,"reason":"符合"}'::jsonb, false, 'fake')`,
	);

	for (const scope of [
		{ account: alice },
		{ account: adminActive },
		"all",
	] as const) {
		await withReadSnapshot(scope, async (c) => {
			const hidden = await c.query(
				"select kind, input_key from conclusion where kind = 'resume_parse'",
			);
			assert.equal(hidden.rowCount, 0);

			const visible = await c.query<{ kind: string; input_key: string }>(
				"select kind, input_key from conclusion order by kind, input_key",
			);
			assert.deepEqual(visible.rows, [
				{ kind: "assess", input_key: "crit:seg-1" },
			]);
		});
	}
});

test("run / run_event：系统任务仅活跃管理员可读，停用管理员与普通账号不可读，模块门控生效", async () => {
	const insertRun = async (
		kind: "sync" | "copilot" | "resume_import" | "search_compile",
		subjectId: string,
		ownerId: string | null,
	) => {
		const {
			rows: [row],
		} = await pool.query<{ id: string }>(
			`insert into run(kind, subject_id, owner_id, status, lease_until, finished_at)
			 values ($1, $2, $3, 'done', now(), now()) returning id`,
			[kind, subjectId, ownerId],
		);
		assert.ok(row);
		await pool.query(
			`insert into run_event(run_id, seq, type, payload)
			 values ($1, 1, 'done', $2::jsonb)`,
			[row.id, JSON.stringify({ kind })],
		);
		return row.id;
	};

	const sysRun = await insertRun("sync", "task:1", null);
	const copilotRun = await insertRun("copilot", "session:1", alice);
	const importRun = await insertRun("resume_import", "import:1", alice);
	const searchRun = await insertRun("search_compile", "turn:1", alice);

	const readRuns = (scope: Parameters<typeof withReadSnapshot>[0]) =>
		withReadSnapshot(scope, async (c) => {
			const runs = await c.query<{ id: string; kind: string }>(
				"select id, kind from run order by kind, id",
			);
			const events = await c.query<{ run_id: string }>(
				"select run_id from run_event order by run_id",
			);
			return {
				runs: runs.rows.map((r) => r.id),
				eventRuns: events.rows.map((r) => r.run_id),
			};
		});

	await withDeployment(configWith({ copilot: true, pool: true }), async () => {
		// 普通账号看不到系统任务（owner_id is null），只看得到自己的私有任务
		const aliceView = await readRuns({ account: alice });
		assert.ok(!aliceView.runs.includes(sysRun));
		assert.ok(!aliceView.eventRuns.includes(sysRun));
		assert.deepEqual(
			[...aliceView.runs].sort(),
			[copilotRun, importRun, searchRun].sort(),
		);
		assert.deepEqual(
			[...aliceView.eventRuns].sort(),
			[copilotRun, importRun, searchRun].sort(),
		);

		// 跨账号看不到他人的任务与事件
		assert.deepEqual(await readRuns({ account: bob }), {
			runs: [],
			eventRuns: [],
		});

		// 停用管理员看不到系统任务及事件
		assert.deepEqual(await readRuns({ account: adminBanned }), {
			runs: [],
			eventRuns: [],
		});

		// 活跃管理员可以看到系统任务及事件，但看不到他人的私有任务
		assert.deepEqual(await readRuns({ account: adminActive }), {
			runs: [sysRun],
			eventRuns: [sysRun],
		});

		// scope='*' 仍不得读出严格私有的 copilot 与 resume_import 任务
		const allView = await readRuns("all");
		assert.ok(allView.runs.includes(sysRun));
		assert.ok(allView.runs.includes(searchRun));
		assert.ok(!allView.runs.includes(copilotRun));
		assert.ok(!allView.runs.includes(importRun));
		assert.ok(!allView.eventRuns.includes(copilotRun));
		assert.ok(!allView.eventRuns.includes(importRun));
	});

	// copilot 关闭时 copilot run 与 run_event 均不可见
	await withDeployment(configWith({ copilot: false, pool: true }), async () => {
		const view = await readRuns({ account: alice });
		assert.ok(!view.runs.includes(copilotRun));
		assert.ok(!view.eventRuns.includes(copilotRun));
		assert.ok(view.runs.includes(importRun));
		assert.ok(view.runs.includes(searchRun));
	});

	// pool 关闭时 resume_import run 与 run_event 均不可见
	await withDeployment(configWith({ copilot: true, pool: false }), async () => {
		const view = await readRuns({ account: alice });
		assert.ok(!view.runs.includes(importRun));
		assert.ok(!view.eventRuns.includes(importRun));
		assert.ok(view.runs.includes(copilotRun));
		assert.ok(view.runs.includes(searchRun));
	});
});
