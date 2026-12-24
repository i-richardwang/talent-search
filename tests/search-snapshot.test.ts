import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, describe, test } from "node:test";
import { sql } from "drizzle-orm";
import { UI_ORIGIN } from "#/kernel/audit";
import {
	account,
	answerChat,
	conclude,
	judged,
	ORG,
	OWNER,
	seed,
	segmentNumber,
	setup,
} from "./fixture";

const teardown = await setup();
after(teardown);

// 必须在 setup() 设置临时库环境变量后再动态导入 #/db。
const { db, pool } = await import("#/platform/db");
const { withCorpusSnapshot } = await import("#/platform/db/snapshot");
const { compileState, createTurn, listRecent, loadThread, settleCompile } =
	await import("#/capabilities/search/turn-store");
const { actorOf } = await import("#/platform/auth/access");
const { executeQuery } = await import("#/capabilities/executor");
const { personPage } = await import("#/capabilities/people/queries");
const { loadVerificationPlan } = await import("#/capabilities/search/verify");
const { matchInTurn, readPersonMatch } = await import(
	"#/capabilities/search/turns"
);
const { verifyTurn } = await import("#/agents/search/verify");

describe("语料快照", () => {
	async function writeOne(personId: string) {
		const writer = await pool.connect();
		try {
			await writer.query("begin");
			await writer.query("set local lock_timeout = '3s'");
			await writer.query(
				"insert into person (person_id, is_employee) values ($1, true)",
				[personId],
			);
			await writer.query(
				`with source as (
					insert into profile_source (person_id, source_kind, visibility, org_path, active, captured_day, name)
					values ($1, 'hris', 'org', '', true, current_date, $1) returning id)
				 insert into experience (source_id, person_id, kind, start_date, months)
				 select id, $1, 'internal', '2020-01-01', 12 from source`,
				[personId],
			);
			await writer.query("commit");
		} finally {
			writer.release();
		}
	}

	test("一次快照里的多条语句只看得见一个整体", async () => {
		await seed([
			{
				personId: "SNAP001",
				name: "快照前就在",
				segments: [{ title: "快照读取验证", months: 12 }],
			},
		]);
		const count = (store: { execute: typeof db.execute }) =>
			store
				.execute<{ n: number }>(sql`select count(*)::int as n from experience`)
				.then((r) => r.rows[0]?.n);

		let before: number | undefined;
		await withCorpusSnapshot("all", async (store) => {
			before = await count(store);
			await writeOne("SNAP002");
			assert.equal(await count(store), before, "同一次快照里两次读取必须一致");
		});
		assert.equal(await count(db), (before ?? 0) + 1, "快照之外看得见那一笔");
	});
});

describe("搜索记录按本人的读取范围取", () => {
	async function searched(criterion = "做过快照") {
		const { turnId, compile } = await createTurn(
			OWNER,
			{ kind: "sentence", text: "快照口径" },
			UI_ORIGIN,
		);
		assert.ok(compile);
		await settleCompile(
			compile,
			{ spec: { conditions: [judged("dev", ["快照口径"], criterion)] } },
			[],
		);
		return turnId;
	}
	const reads = (owner: string, turnId: string) => ({
		thread: () => loadThread(owner, turnId),
		state: () => compileState(owner, turnId),
		plan: () => loadVerificationPlan(owner, turnId, { mode: "frontier" }),
		match: () => matchInTurn(owner, turnId, {}, "SNAP-T1"),
		recent: async () =>
			(await listRecent(owner, 10)).find((row) => row.turnId === turnId) ??
			null,
	});

	test("本人读得到，别人读不到；行级权限收紧时五处读取一起变空，没有一处绕开它", async () => {
		await seed([
			{
				personId: "SNAP-T1",
				name: "快照样例",
				segments: [{ title: "快照口径", months: 12 }],
			},
		]);
		const turnId = await searched();
		await conclude(turnId, "做过快照", true, ["SNAP-T1"]);
		const other = await account("synthetic-other", [ORG]);
		for (const [name, read] of Object.entries(reads(OWNER, turnId)))
			assert.ok(await read(), name);
		for (const [name, read] of Object.entries(reads(other, turnId)))
			assert.equal(await read(), null, name);
		// 只对只读角色生效：谁还在用默认身份读，谁就照样读得到。
		await db.execute(sql`
			create policy closed_for_test on search_turn as restrictive
			for select to talent_reader using (false)`);
		try {
			for (const [name, read] of Object.entries(reads(OWNER, turnId)))
				assert.equal(await read(), null, name);
		} finally {
			await db.execute(sql`drop policy closed_for_test on search_turn`);
		}
		for (const [name, read] of Object.entries(reads(OWNER, turnId)))
			assert.ok(await read(), name);
	});

	test("未完成这一轮查运行状态同样服从 run 的行级权限", async () => {
		const { turnId, compile } = await createTurn(
			OWNER,
			{ kind: "sentence", text: "运行快照口径" },
			UI_ORIGIN,
		);
		assert.ok(compile);
		const other = await account("synthetic-run-other", [ORG]);
		assert.equal(await compileState(other, turnId), null);
		const before = await compileState(OWNER, turnId);
		assert.equal(before?.settled, false);
		assert.equal(before.run?.id, compile.id);
		await db.execute(sql`
			create policy closed_run_for_test on run as restrictive
			for select to talent_reader using (false)`);
		try {
			const blocked = await compileState(OWNER, turnId);
			assert.equal(blocked?.settled, false);
			assert.equal(blocked.run, null);
		} finally {
			await db.execute(sql`drop policy closed_run_for_test on run`);
		}
		const after = await compileState(OWNER, turnId);
		assert.equal(after?.settled, false);
		assert.equal(after.run?.id, compile.id);
	});

	test("问模型时不占着数据库连接：取数的快照在发请求之前就已结束", async () => {
		const turnId = await searched("负责快照");
		const busy: number[] = [];
		const restore = answerChat((_, prompt) => {
			busy.push(pool.totalCount - pool.idleCount);
			return {
				elements: [
					{
						n: segmentNumber(prompt),
						verdict: "fit",
						score: 90,
						quote: null,
						reason: "做过快照",
					},
				],
			};
		});
		try {
			const counts = await verifyTurn(OWNER, turnId, { mode: "frontier" });
			assert.deepEqual(counts, { verified: 1, cached: 0, failed: 0 });
			assert.deepEqual(busy, [0]);
			const again = await verifyTurn(OWNER, turnId, { mode: "frontier" });
			assert.deepEqual(again, { verified: 0, cached: 1, failed: 0 });
			assert.deepEqual(busy, [0]);
		} finally {
			restore();
		}
	});
});

describe("单独取一个人的依据", () => {
	const PERSON = "SNAP-V1";
	const actor = actorOf(
		{
			id: OWNER,
			name: "合成账号",
			username: "synthetic.owner",
			role: null,
			poolAccess: "none",
		},
		{ kind: "session" },
	);
	const views = async () => {
		const { rows } = await pool.query<{
			action: string;
			channel: string;
			person_ids: string[];
		}>(
			`select action, channel, person_ids from audit_event
			 where resource_type = 'person' and resource_id = $1 and user_id = $2`,
			[PERSON, OWNER],
		);
		return rows;
	};

	test("与打开档案记同一条查看，一天只有一条；没取到人不记；记不上就不给看", async () => {
		await seed([
			{
				personId: PERSON,
				name: "查看样例",
				segments: [{ title: "查看口径", months: 12 }],
			},
		]);
		const { turnId, compile } = await createTurn(
			OWNER,
			{ kind: "sentence", text: "查看口径" },
			UI_ORIGIN,
		);
		assert.ok(compile);
		await settleCompile(
			compile,
			{ spec: { conditions: [judged("dev", ["查看口径"], "做过查看")] } },
			[],
		);
		const read = (over: { turnId?: string; personId?: string } = {}) =>
			executeQuery(readPersonMatch, actor, "ui", {
				turnId,
				filters: {},
				personId: PERSON,
				...over,
			});

		assert.equal(await read(), null, "去留未定时不提供匹配详情");
		await conclude(turnId, "做过查看", true, [PERSON]);
		for (const nobody of [{ turnId: "missing" }, { personId: "SNAP-NONE" }])
			assert.equal(await read(nobody), null);
		assert.deepEqual(await views(), []);
		const { rows } = await pool.query(
			"select 1 from audit_event where resource_id = 'SNAP-NONE'",
		);
		assert.equal(rows.length, 0);

		await pool.query(`
			create function refuse_audit() returns trigger language plpgsql as
				$$ begin raise exception '合成的审计故障'; end $$;
			create trigger refuse_audit before insert on audit_event
				for each row execute function refuse_audit()`);
		try {
			await assert.rejects(read());
		} finally {
			await pool.query(
				"drop trigger refuse_audit on audit_event; drop function refuse_audit()",
			);
		}
		assert.deepEqual(await views(), []);

		const match = await read();
		assert.equal(match?.verification.personId, PERSON);
		await read();
		assert.ok(
			await executeQuery(personPage, actor, "ui", { personId: PERSON }),
		);
		await read();
		assert.deepEqual(await views(), [
			{ action: "view", channel: "ui", person_ids: [PERSON] },
		]);
	});

	test("页面只经带审计的那一条路取，助手与外部令牌用不了", async () => {
		const source = await readFile(
			new URL("../src/surfaces/rpc/search-functions.ts", import.meta.url),
			"utf8",
		);
		assert.match(
			source,
			/executeQuery\(readPersonMatch, context\.viewer, "ui", data\)/,
		);
		assert.doesNotMatch(source, /matchInTurn/);
		for (const channel of ["copilot", "mcp"] as const)
			await assert.rejects(
				executeQuery(
					readPersonMatch,
					actor,
					channel,
					{ turnId: "missing", filters: {}, personId: PERSON },
					{ zone: "workspace" },
				),
			);
	});
});
