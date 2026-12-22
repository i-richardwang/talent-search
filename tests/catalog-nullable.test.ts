import assert from "node:assert/strict";
import { after, test } from "node:test";
import { sql } from "drizzle-orm";
import { RELATIONS } from "#/kernel/search/catalog";
import { addEmployee, addExternalCandidate, OWNER, setup } from "./fixture";

const teardown = await setup();
after(teardown);

const { pool } = await import("#/platform/db");
const { withCorpusSnapshot } = await import("#/platform/db/snapshot");
const { catalogSchema } = await import("#/platform/db/catalog-schema");

/** 每种记录都只填库里不许空的部分：视图里还有值的列，才是一定有值的列。 */
async function seedBarest() {
	const employed = await addEmployee({ personId: "BARE-EMP", name: "合成甲" });
	const source = await addExternalCandidate({
		personId: "BARE-EXT",
		name: "合成乙",
		range: { visibility: "public", orgPath: null },
		addedBy: OWNER,
	});
	await pool.query(
		`insert into experience(source_id,person_id,kind,start_date,months)
		 values($1,'BARE-EMP','internal','2020-01-01',1),($2,'BARE-EXT','external','2020-01-01',1)`,
		[employed, source],
	);
	await pool.query(
		"insert into person_education(source_id,person_id,school) values($1,'BARE-EXT','甲校')",
		[source],
	);
	await pool.query(
		"insert into person_education(source_id,person_id,major) values($1,'BARE-EXT','甲专业')",
		[source],
	);
	await pool.query(
		`insert into record_stream(stream,kind,label) values('r','rating','合成评级'),('s','status','合成状态')`,
	);
	await pool.query("insert into scale(stream,value,rank) values('r','A',1)");
	await pool.query(
		`insert into employee_record(person_id,stream,period_start,value)
		 values('BARE-EMP','r','2020-01-01','不在档位表里'),('BARE-EMP','s','2020-01-01','甲')`,
	);
	await pool.query(
		`insert into person_touch(person_id,notes) values('BARE-EXT','甲')`,
	);
	await pool.query(
		`insert into person_touch(person_id,next_follow_up_at) values('BARE-EXT',current_date + 1)`,
	);
	const {
		rows: [process],
	} = await pool.query<{ id: number }>(
		`insert into interview_process(source_id,person_id,external_id) values($1,'BARE-EXT','x') returning id`,
		[source],
	);
	await pool.query(
		"insert into interview_round(process_id,person_id,round_no) values($1,'BARE-EXT',1)",
		[process?.id],
	);
}

test("目录里标为一定有值的列，正是视图里不会空的那些", async () => {
	await seedBarest();
	const wrong = await withCorpusSnapshot("all", async (store) => {
		const found: string[] = [];
		for (const relation of RELATIONS) {
			const columns = Object.entries(relation.columns);
			const { rows } = await store.execute<{ total: number; blank: number[] }>(
				sql`select count(*)::int as total, array[${sql.join(
					columns.map(
						([name]) =>
							sql`count(*) filter (where ${sql.identifier(name)} is null)::int`,
					),
					sql`, `,
				)}] as blank from ${sql.identifier(catalogSchema())}.${sql.identifier(relation.name)}`,
			);
			const [row] = rows;
			assert.ok(row && row.total > 0, `${relation.name} 没有样例行`);
			for (const [i, [name, column]] of columns.entries())
				if ((row.blank[i] ?? 0) > 0 === (column.nullable === false))
					found.push(`${relation.name}.${name}`);
		}
		return found;
	});
	assert.deepEqual(wrong, []);
});
