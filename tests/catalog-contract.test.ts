import assert from "node:assert/strict";
import { after, beforeEach, describe, test } from "node:test";
import { sql } from "drizzle-orm";
import { RELATIONS } from "#/kernel/search/catalog";
import {
	addEmployee,
	addExternalCandidate,
	OWNER,
	seed,
	seedCompanies,
	setup,
} from "./fixture";

const teardown = await setup();
after(teardown);

const { db, pool } = await import("#/platform/db");
const {
	company,
	companyAlias,
	experience,
	industry,
	profileSource,
	recordStream,
	scale,
} = await import("#/platform/db/schema");
const { companyFacts, discover } = await import(
	"#/capabilities/search/discover"
);
const { withCorpusSnapshot } = await import("#/platform/db/snapshot");
const { catalogSchema } = await import("#/platform/db/catalog-schema");

async function resetCatalogData() {
	await pool.query("delete from person");
	await db.delete(recordStream);
	await db.delete(scale);
	await db.delete(companyAlias);
	await db.delete(company);
	await db.delete(industry);
}

describe("行业树与目录取值发现", () => {
	beforeEach(resetCatalogData);

	test("行业树、目录取值和提示词人数完整一致，超过一百项也不丢失", async () => {
		const names = Array.from(
			{ length: 101 },
			(_, i) => `合成行业${String(i).padStart(3, "0")}`,
		);
		await seed(
			names.map((_, i) => ({
				personId: `IND${i}`,
				name: `合成样例${i}`,
				segments: [],
			})),
		);
		await seedCompanies(
			Object.fromEntries(names.map((name) => [name, null])),
			names.map((name, i) => ({
				name: `合成公司${i}`,
				industries: [name],
				mainIndustries: [name],
			})),
		);
		const sources = await db
			.select({ id: profileSource.id, personId: profileSource.personId })
			.from(profileSource);
		const sourceOf = new Map(sources.map((s) => [s.personId, s.id]));
		await db.insert(experience).values(
			names.map((_, i) => ({
				sourceId: sourceOf.get(`IND${i}`) as string,
				personId: `IND${i}`,
				kind: "external" as const,
				company: `合成公司${i}`,
				startDate: "2020-01-01",
				endDate: "2021-01-01",
				months: 12,
			})),
		);
		const facts = await companyFacts("all");
		assert.equal(facts.industries.length, names.length);
		assert.equal(facts.recognized, names.length);
		for (const column of ["main_industries", "industries"]) {
			const found = await discover("all", { relation: "experience", column });
			if (found.kind !== "values") throw new Error("该是一列取值");
			assert.deepEqual(found.values.map((v) => v.name).toSorted(), names);
			assert.ok(found.values.every((v) => v.people === 1));
		}
		assert.ok(facts.industries.every((i) => i.main === 1 && i.any === 1));
	});
});

describe("目录视图非空声明", () => {
	beforeEach(resetCatalogData);

	/** 每种记录都只填库里不许空的部分：视图里还有值的列，才是一定有值的列。 */
	async function seedBarest() {
		const employed = await addEmployee({
			personId: "BARE-EMP",
			name: "合成甲",
		});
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
				const { rows } = await store.execute<{
					total: number;
					blank: number[];
				}>(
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
});
