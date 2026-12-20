/** 在已恢复的旧库副本上运行。来源 schema 只读，目标为空且已由 db:push 建好。 */
import "@tanstack/react-start/server-only";
import { PgDialect } from "drizzle-orm/pg-core";
import type { PoolClient } from "pg";
import { deriveStandard } from "#/capabilities/corpus/derive-standard";
import { phraseContentSql } from "#/capabilities/corpus/phrases";
import { SEGMENT_CONTENT } from "#/capabilities/search/verdict";
import { pool } from "#/platform/db";
import { corpusTransaction } from "#/platform/db/corpus-session";
import { upgradePersonQueries } from "./upgrade-person-queries";

function ident(name: string) {
	return `"${name.replaceAll('"', '""')}"`;
}

type Column = { column_name: string; is_identity: string };
async function columns(client: PoolClient, schema: string, table: string) {
	const { rows } = await client.query<Column>(
		"select column_name,is_identity from information_schema.columns where table_schema=$1 and table_name=$2 and is_generated='NEVER' order by ordinal_position",
		[schema, table],
	);
	if (!rows.length) throw new Error(`缺少表 ${schema}.${table}`);
	return rows;
}

async function defaultsFor(
	client: PoolClient,
	schema: string,
	table: string,
	fallbacks: Record<string, string>,
) {
	const existing = new Set(
		(await columns(client, schema, table)).map((column) => column.column_name),
	);
	const replace: Record<string, string> = {};
	for (const [name, expr] of Object.entries(fallbacks)) {
		if (!existing.has(name)) replace[name] = expr;
	}
	return replace;
}

const ARCHIVE_TEXT_IDENTITY =
	"d2de53aae6808004a827648d37124e4e19b638b9d0173368695900827a1ab851";

const commonBefore = [
	"account_scope",
	"auth_session",
	"auth_account",
	"auth_verification",
	"sequence_catalog",
	"record_stream",
	"scale",
	"industry",
	"company",
	"company_alias",
	"term",
	"review_word",
	"embedding_cache",
	"completion_cache",
	"derive_schedule",
];
async function importEmployeeArchive(archive: string) {
	if (!/^[a-z_][a-z_0-9]{0,62}$/.test(archive))
		throw new Error("无效的源 schema 名");
	return corpusTransaction(async (c) => {
		const target =
			(await c.query<{ name: string }>("select current_schema() as name"))
				.rows[0]?.name ?? "";
		if (!target || target === archive)
			throw new Error("目标库必须使用独立的空 schema");
		const src = ident(archive);
		const tables = await c.query<{ name: string }>(
			"select table_name as name from information_schema.tables where table_schema=$1 and table_type='BASE TABLE'",
			[target],
		);
		for (const { name } of tables.rows) {
			const used = await c.query(
				`select 1 from ${ident(target)}.${ident(name)} limit 1`,
			);
			if (used.rowCount) throw new Error(`目标表 ${name} 已有数据`);
		}
		const sequences: { table: string; column: string }[] = [];
		async function copy(
			table: string,
			source = table,
			from = "",
			replace: Record<string, string> = {},
		) {
			const cols = await columns(c, target, table);
			const select = cols.map(
				({ column_name: n }) => replace[n] ?? `s.${ident(n)}`,
			);
			for (const col of cols)
				if (col.is_identity === "YES")
					sequences.push({ table, column: col.column_name });
			return c.query(`insert into ${ident(target)}.${ident(table)}(${cols.map((v) => ident(v.column_name)).join(",")}) overriding system value
				select ${select.join(",")} from ${src}.${ident(source)} s ${from}`);
		}
		await copy(
			"auth_user",
			"auth_user",
			"",
			await defaultsFor(c, archive, "auth_user", {
				external_pool_access: "'operate'",
			}),
		);
		for (const table of commonBefore) await copy(table);
		await copy(
			"search_turn",
			"search_turn",
			"",
			await defaultsFor(c, archive, "search_turn", {
				attempt_heartbeat_at: "null",
			}),
		);
		await copy("task_run", "task_run", "", {
			trigger: "null",
			processed: "null",
			request_event_id: "null",
		});
		const queries = await upgradePersonQueries(c);
		await c.query(`create temp table archive_person on commit drop as select emp_id,gen_random_uuid()::text as person_id from
			(select emp_id from ${src}.employee union select emp_id from ${src}.audit_event where emp_id is not null) u`);
		await c.query("create unique index on archive_person(emp_id)");
		const linked = "join archive_person m using(emp_id)";
		const people = await copy("person", "employee", linked, {
			...(await defaultsFor(c, archive, "employee", {
				major: "''",
				graduation_year: "null",
			})),
			person_id: "m.person_id",
		});
		await copy("employment", "employee", linked, { person_id: "m.person_id" });
		await c.query(
			"insert into person_identity(person_id,kind,value) select person_id,'emp_id',emp_id from employment",
		);
		await c.query(
			"insert into profile_source(source_kind,person_id) select 'hris',person_id from person",
		);
		const work = await copy("experience", "experience", linked, {
			...(await defaultsFor(c, archive, "experience", {
				experience_type: "'work'",
			})),
			person_id: "m.person_id",
			extract_version: "null",
			extract_prompt_hash: "null",
			extract_content_hash: "null",
			extract_failed: "false",
			align_version: "null",
			align_prompt_hash: "null",
			align_catalog_hash: "null",
			align_failed: "false",
		});
		await c.query(
			"insert into profile_experience(profile_id,person_id,experience_id) select f.id,e.person_id,e.id from experience e join profile_source f using(person_id) where f.source_kind='hris'",
		);
		await copy("employee_record", "employee_record", linked, {
			person_id: "m.person_id",
		});
		await copy("phrase");
		await copy("experience_phrase");
		const { catalogHash } = await deriveStandard(c);
		await c.query(
			`update experience e set
				extract_version=case when source.model_processed then 1 end,
				align_version=case when source.model_processed then 1 end,
				align_catalog_hash=case when source.model_processed then $1 end,
				extract_failed=source.unanswered and source.uses_description,
				align_failed=source.unanswered and not source.uses_description,
				extract_content_hash=case when source.indexed then ${phraseContentSql} end
			from (
				select old.id, old.unanswered,
					old.derived_identity <> $2 as model_processed,
					old.derived_identity is not null or coalesce(p.has_phrases, false) as indexed,
					coalesce(p.uses_description, false) as uses_description
				from ${src}.experience old
				left join (
					select experience_id, true as has_phrases, bool_or(route='description') as uses_description
					from experience_phrase group by experience_id
				) p on p.experience_id=old.id
			) source where e.id=source.id`,
			[catalogHash, ARCHIVE_TEXT_IDENTITY],
		);
		const unscored = await defaultsFor(c, archive, "experience_verdict", {
			match_score: "null",
			score_text_key: "null",
		});
		const content = new PgDialect().sqlToQuery(SEGMENT_CONTENT).sql;
		await copy(
			"experience_verdict",
			"experience_verdict",
			`left join ${src}.experience old on s.content=old.content_key||coalesce(old.derived_identity,'') left join experience e on e.id=old.id`,
			{
				...unscored,
				content: `case when e.id is null then s.content else ${content} end`,
			},
		);
		const audits = await copy(
			"audit_event",
			"audit_event",
			"left join archive_person m using(emp_id)",
			{
				person_ids:
					"case when m.person_id is not null then array[m.person_id] end",
			},
		);
		for (const { table, column } of sequences) {
			await c.query(
				`select setval(pg_get_serial_sequence($1,$2),coalesce(max(${ident(column)}),1),count(*)>0) from ${ident(table)}`,
				[`${target}.${table}`, column],
			);
		}
		return {
			queries,
			people: people.rowCount,
			experiences: work.rowCount,
			audits: audits.rowCount,
		};
	});
}
if (import.meta.main) {
	try {
		const source = process.argv[2];
		if (!source)
			throw new Error("用法：bun run db:import-employees 旧库的只读源schema");
		console.log(await importEmployeeArchive(source));
	} finally {
		await pool.end();
	}
}
