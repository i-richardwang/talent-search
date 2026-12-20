import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { after, test } from "node:test";
import { PgDialect } from "drizzle-orm/pg-core";
import type { PoolClient } from "pg";
import { deploymentOf } from "#/kernel/modules";
import {
	conclude,
	fakeEmbedding,
	OWNER,
	openSearch,
	seed,
	setup,
} from "./fixture";

const teardown = await setup({ corpusWriter: true });
after(teardown);

// 须在 setup() 切换至临时 schema 之后再动态加载数据库与能力层模块。
const { pool } = await import("#/platform/db");
const { catalogSchema } = await import("#/platform/db/catalog-schema");
const { acquireCorpusSession } = await import("#/platform/db/corpus-session");
const { withReadSnapshot } = await import("#/platform/db/snapshot");
const { withDeployment } = await import("#/platform/runtime/deployment");
const { progress } = await import("#/capabilities/corpus/derive");
const { sourceConfig } = await import("#/capabilities/corpus/sources");
const { sync } = await import("#/capabilities/corpus/sync");
const { SEGMENT_CONTENT } = await import("#/capabilities/search/verdict");

function assertIsolatedSchema(schema: string) {
	assert.match(
		schema,
		/^talent_test_\d+_[0-9a-f]{8}$/,
		`拒绝在非临时 schema 上执行破坏性测试操作：${schema}`,
	);
}

/** 将当前隔离 schema 的数据转换为 c569b5f 员工单表旧库结构，供迁移脚本从零导入验证。 */
async function snapshotAsLegacyArchive(
	c: PoolClient,
	schema: string,
	archive: string,
	derivedIdentity = "synthetic-model-v1",
) {
	assertIsolatedSchema(schema);
	const { rows: tables } = await c.query<{ tablename: string }>(
		"select tablename from pg_tables where schemaname=$1",
		[schema],
	);
	await c.query(`drop schema if exists ${archive} cascade`);
	await c.query(`create schema ${archive}`);
	for (const { tablename } of tables)
		await c.query(`create table ${archive}.${tablename} as table ${tablename}`);

	await c.query(
		`alter table ${archive}.auth_user drop column external_pool_access`,
	);
	const bio = await c.query<{ column_name: string }>(
		`select column_name from information_schema.columns
		 where table_schema=$1 and table_name='person'
		   and column_name not in ('person_id', 'major', 'graduation_year')
		 order by ordinal_position`,
		[schema],
	);
	await c.query(`create table ${archive}.employee as select e.*,
		${bio.rows.map(({ column_name: n }) => `p.${n}`).join(",")}
		from employment e join person p using(person_id)`);
	await c.query(`alter table ${archive}.employee drop column person_id`);

	await c.query(
		`alter table ${archive}.audit_event alter column person_ids type text using person_ids[1]`,
	);
	await c.query(
		`alter table ${archive}.audit_event rename column person_ids to emp_id`,
	);
	await c.query(`update ${archive}.audit_event a set emp_id=e.emp_id
		from employment e where e.person_id=a.emp_id`);

	await c.query(
		`alter table ${archive}.task_run drop column trigger, drop column processed, drop column request_event_id`,
	);

	for (const t of ["experience", "employee_record"]) {
		await c.query(`alter table ${archive}.${t} add column emp_id text`);
		await c.query(`update ${archive}.${t} t set emp_id=e.emp_id
			from employment e where e.person_id=t.person_id`);
		await c.query(`alter table ${archive}.${t} drop column person_id`);
	}

	await c.query(`alter table ${archive}.experience
		drop column experience_type,
		drop column extract_version,
		drop column extract_prompt_hash,
		drop column extract_content_hash,
		drop column extract_failed,
		drop column align_version,
		drop column align_prompt_hash,
		drop column align_catalog_hash,
		drop column align_failed,
		add column derived_identity text,
		add column unanswered boolean not null default false`);
	await c.query(
		`update ${archive}.experience set
			derived_identity=$1,
			content_key=md5(emp_id || E'\\x1f' || kind || E'\\x1f' || unemployed::text || E'\\x1f' || (start_date - date '1970-01-01')::text || E'\\x1f' || coalesce((end_date - date '1970-01-01')::text, '') || E'\\x1f' || company || E'\\x1f' || department || E'\\x1f' || department_path || E'\\x1f' || coalesce(company_meta::text, '') || E'\\x1f' || title || E'\\x1f' || seq_l1 || E'\\x1f' || seq_l2 || E'\\x1f' || seq_l3 || E'\\x1f' || level || E'\\x1f' || description)`,
		[derivedIdentity],
	);
	return tables.map(({ tablename }) => tablename);
}

function runImport(archive: string) {
	const child = spawnSync(
		process.execPath,
		["--no-env-file", "scripts/import-employee-archive.ts", archive],
		{ env: process.env, encoding: "utf8" },
	);
	assert.equal(child.status, 0, child.stderr);
}

async function modelProgress(c: PoolClient) {
	const prevUrl = process.env.EXTRACT_BASE_URL;
	const prevModel = process.env.EXTRACT_MODEL;
	const prevMode = process.env.DERIVE_MODE;
	process.env.DERIVE_MODE = "model";
	process.env.EXTRACT_BASE_URL = "http://127.0.0.1:9/v1";
	process.env.EXTRACT_MODEL = "synthetic-extract";
	try {
		return await progress(c);
	} finally {
		if (prevUrl === undefined) delete process.env.EXTRACT_BASE_URL;
		else process.env.EXTRACT_BASE_URL = prevUrl;
		if (prevModel === undefined) delete process.env.EXTRACT_MODEL;
		else process.env.EXTRACT_MODEL = prevModel;
		if (prevMode === undefined) delete process.env.DERIVE_MODE;
		else process.env.DERIVE_MODE = prevMode;
	}
}

test("c569b5f 员工单表升级保留员工解析成果、词表、缓存、审计与评分，迁完无需重解析且纯净寻才可读", async () => {
	await seed([
		{
			personId: "archive-employee",
			name: "合成员工",
			segments: [
				{ title: "合成内部岗位", months: 12 },
				{
					kind: "external",
					company: "合成前司",
					title: "算法工程师",
					description: "负责推荐系统核心召回与排序架构",
					seqInferredL1: "技术",
					seqInferredL2: "算法",
					months: 24,
					extracted: {
						skills: [{ text: "推荐系统", engagement: "主导" }],
					},
				},
			],
		},
	]);
	await pool.query(
		"insert into sequence_catalog(seq_l1, seq_l2) values ('技术', '算法')",
	);
	await pool.query(
		"insert into term(word, canonical) values ('推荐系统', '推荐系统'), ('RecSys', '推荐系统')",
	);
	await pool.query(
		`insert into completion_cache(identity, text_sha, payload) values ('id-1', 'sha-1', '{"ok":true}'::jsonb)`,
	);
	await pool.query(
		"insert into embedding_cache(space_id, model, text_sha, embedding) values ('s1', 'm1', 'sha-1', $1)",
		[fakeEmbedding("推荐系统")],
	);
	const { recordPeople } = await import("#/platform/audit/audit");
	await recordPeople(pool, {
		action: "view",
		userId: OWNER,
		personIds: ["archive-employee"],
	});
	await pool.query(
		"insert into audit_event(user_id, action, person_ids) values ($1, 'export', array['archive-employee'])",
		[OWNER],
	);
	const root = await openSearch();
	await pool.query("update search_turn set spec=$2 where id=$1", [
		root,
		{
			query: {
				conditions: [
					{
						id: "c1",
						label: "合成条件",
						mode: "must",
						from: "experience",
						where: "e.emp_id = p.emp_id",
					},
				],
			},
		},
	]);
	await conclude(root, "合成判据", true, ["archive-employee"]);
	await pool.query(
		"update experience_verdict set match_score=80, score_text_key='synthetic-score'",
	);

	const c = await pool.connect();
	const schema = (await c.query("select current_schema() as s")).rows[0].s;
	assertIsolatedSchema(schema);
	const archive = `${schema}_archive`;
	const segmentContentSql = new PgDialect().sqlToQuery(SEGMENT_CONTENT).sql;
	try {
		const tables = await snapshotAsLegacyArchive(c, schema, archive);
		await c.query(`update ${archive}.experience_verdict v
			set content=old.content_key || coalesce(old.derived_identity, '')
			from experience e
			join ${archive}.experience old on old.id=e.id
			where v.content=${segmentContentSql}`);

		for (const scored of [true, false]) {
			await c.query(`truncate ${tables.join(",")} cascade`);
			if (!scored)
				await c.query(
					`alter table ${archive}.experience_verdict drop column match_score, drop column score_text_key`,
				);
			runImport(archive);

			const user = await c.query(
				"select external_pool_access from auth_user where id=$1",
				[OWNER],
			);
			assert.deepEqual(user.rows, [{ external_pool_access: "operate" }]);

			const personRow = await c.query(
				"select p.major, p.graduation_year, e.emp_id from person p join employment e using(person_id)",
			);
			assert.deepEqual(personRow.rows, [
				{ major: "", graduation_year: null, emp_id: "archive-employee" },
			]);

			const segs = await c.query(
				`select kind, experience_type, seq_inferred_l1, seq_inferred_l2,
					extract_version, align_version, extract_failed, align_failed,
					extract_content_hash is not null as has_hash
				 from experience order by kind`,
			);
			assert.deepEqual(segs.rows, [
				{
					kind: "external",
					experience_type: "work",
					seq_inferred_l1: "技术",
					seq_inferred_l2: "算法",
					extract_version: 1,
					align_version: 1,
					extract_failed: false,
					align_failed: false,
					has_hash: true,
				},
				{
					kind: "internal",
					experience_type: "work",
					seq_inferred_l1: "",
					seq_inferred_l2: "",
					extract_version: 1,
					align_version: 1,
					extract_failed: false,
					align_failed: false,
					has_hash: true,
				},
			]);

			const state = await modelProgress(c);
			assert.equal(state.total, 2);
			assert.equal(state.done, 2);
			assert.equal(state.extractDone, 2);
			assert.equal(state.alignDone, 2);

			const skills = await c.query(
				`select p.text, ep.engagement from experience_phrase ep
				 join phrase p on p.id=ep.phrase_id where ep.route='skill'`,
			);
			assert.deepEqual(skills.rows, [{ text: "推荐系统", engagement: "主导" }]);
			assert.equal(
				(await c.query("select count(*)::int as n from term")).rows[0].n,
				2,
			);
			assert.equal(
				(await c.query("select count(*)::int as n from completion_cache"))
					.rows[0].n,
				1,
			);
			assert.equal(
				(await c.query("select count(*)::int as n from embedding_cache"))
					.rows[0].n,
				1,
			);

			const upgradedTurn = await c.query(
				"select spec->'query'->'conditions'->0->>'where' as cond from search_turn where id=$1",
				[root],
			);
			assert.equal(upgradedTurn.rows[0].cond, "e.person_id = p.person_id");

			const audit = await c.query(
				`select a.action, a.person_ids=array[e.person_id] as mapped
				 from audit_event a cross join employment e
				 where a.action in ('view', 'export') order by a.action`,
			);
			assert.deepEqual(audit.rows, [
				{ action: "export", mapped: true },
				{ action: "view", mapped: true },
			]);

			const verdicts = await c.query(
				`select e.kind, v.fits, v.match_score, v.score_text_key,
					v.content=${segmentContentSql} as mapped
				 from experience_verdict v
				 join experience e on v.content=${segmentContentSql}
				 order by e.kind`,
			);
			assert.deepEqual(verdicts.rows, [
				{
					kind: "external",
					fits: true,
					match_score: scored ? 80 : null,
					score_text_key: scored ? "synthetic-score" : null,
					mapped: true,
				},
				{
					kind: "internal",
					fits: true,
					match_score: scored ? 80 : null,
					score_text_key: scored ? "synthetic-score" : null,
					mapped: true,
				},
			]);

			const cat = catalogSchema();
			const visible = await withDeployment(deploymentOf("search"), () =>
				withReadSnapshot({ account: OWNER }, async (client) => {
					const people = await client.query(
						`select person_id, talent_type from "${cat}".person`,
					);
					const external = await client.query(
						`select seq_l1, seq_l2, skills from "${cat}".experience where kind='external'`,
					);
					return { people: people.rows, external: external.rows };
				}),
			);
			assert.equal(visible.people.length, 1);
			assert.equal(visible.people[0]?.talent_type, "在职员工");
			assert.deepEqual(visible.external, [
				{ seq_l1: "技术", seq_l2: "算法", skills: ["推荐系统"] },
			]);
		}
	} finally {
		await c.query(`drop schema if exists ${archive} cascade`);
		c.release();
	}
});

test("旧库迁移后再次执行 HRIS 同步，复用人员编号与内容键并完整保留既有解析成果", async () => {
	const c = await pool.connect();
	const schema = (await c.query("select current_schema() as s")).rows[0].s;
	assertIsolatedSchema(schema);
	const archive = `${schema}_sync_archive`;
	try {
		const { rows: existingTables } = await c.query<{ tablename: string }>(
			"select tablename from pg_tables where schemaname=$1",
			[schema],
		);
		await c.query(
			`truncate ${existingTables
				.map(({ tablename }) => tablename)
				.filter((t) => !t.startsWith("auth_") && t !== "account_scope")
				.join(",")} cascade`,
		);

		const runSampleSync = async () => {
			const lines: string[] = [];
			const session = await acquireCorpusSession(true, "sync", 8000);
			assert.ok(session, "应能取得语料写入会话");
			try {
				await sync(session, sourceConfig(), (line) => lines.push(line));
			} finally {
				await session.release();
			}
			return lines;
		};

		await runSampleSync();

		const sampleExternal = await c.query<{ id: number }>(
			"select id from experience where kind='external' and not unemployed order by id limit 1",
		);
		const targetExpId = sampleExternal.rows[0]?.id;
		assert.ok(targetExpId !== undefined, "合成样例应至少含一段外部经历");
		await c.query(
			"update experience set seq_inferred_l1='技术', seq_inferred_l2='研发' where id=$1",
			[targetExpId],
		);
		const {
			rows: [insertedPhrase],
		} = await c.query<{ id: number }>(
			"insert into phrase(text) values ('合成迁移技能') on conflict(text_key) do update set text=excluded.text returning id",
		);
		await c.query(
			"insert into experience_phrase(experience_id, route, phrase_id, engagement) values ($1, 'skill', $2, '主导')",
			[targetExpId, insertedPhrase?.id],
		);

		const tables = await snapshotAsLegacyArchive(c, schema, archive);
		await c.query(`truncate ${tables.join(",")} cascade`);
		runImport(archive);

		const beforeSync = await c.query<{
			emp_id: string;
			person_id: string;
		}>("select emp_id, person_id from employment order by emp_id");
		const beforeExp = await c.query<{
			id: number;
			seq_inferred_l1: string;
			seq_inferred_l2: string;
			extract_version: number | null;
			align_version: number | null;
		}>(
			"select id, seq_inferred_l1, seq_inferred_l2, extract_version, align_version from experience where id=$1",
			[targetExpId],
		);
		assert.deepEqual(beforeExp.rows, [
			{
				id: targetExpId,
				seq_inferred_l1: "技术",
				seq_inferred_l2: "研发",
				extract_version: 1,
				align_version: 1,
			},
		]);

		const resyncLogs = await runSampleSync();

		const afterSync = await c.query<{
			emp_id: string;
			person_id: string;
		}>("select emp_id, person_id from employment order by emp_id");
		assert.deepEqual(afterSync.rows, beforeSync.rows);

		const afterExp = await c.query<{
			id: number;
			seq_inferred_l1: string;
			seq_inferred_l2: string;
			extract_version: number | null;
			align_version: number | null;
		}>(
			"select id, seq_inferred_l1, seq_inferred_l2, extract_version, align_version from experience where id=$1",
			[targetExpId],
		);
		assert.deepEqual(afterExp.rows, beforeExp.rows);

		const preservedSkill = await c.query(
			`select p.text, ep.engagement from experience_phrase ep
			 join phrase p on p.id=ep.phrase_id
			 where ep.experience_id=$1 and ep.route='skill' and p.text='合成迁移技能'`,
			[targetExpId],
		);
		assert.deepEqual(preservedSkill.rows, [
			{ text: "合成迁移技能", engagement: "主导" },
		]);

		const stateAfterResync = await modelProgress(c);
		assert.equal(stateAfterResync.done, stateAfterResync.total);
		assert.ok(
			resyncLogs.some((line) => line.includes("新增 0 段、离开 0 段")),
			`再次同步不应重建既有经历：${resyncLogs.join("\n")}`,
		);
	} finally {
		await c.query(`drop schema if exists ${archive} cascade`);
		c.release();
	}
});
