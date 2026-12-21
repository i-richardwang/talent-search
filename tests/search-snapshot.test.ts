import assert from "node:assert/strict";
import { after, describe, test } from "node:test";
import { sql } from "drizzle-orm";
import { seed, setup } from "./fixture";

const teardown = await setup();
after(teardown);

// 必须在 setup() 设置临时库环境变量后再动态导入 #/db。
const { db, pool } = await import("#/platform/db");
const { withCorpusSnapshot } = await import("#/platform/db/snapshot");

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
