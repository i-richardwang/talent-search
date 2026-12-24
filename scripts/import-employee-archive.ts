/** 在已恢复的旧库副本上运行。来源 schema 只读，目标为空且已由 db:migrate 建好。 */
import "@tanstack/react-start/server-only";
import { parseArgs } from "node:util";
import type { PoolClient } from "pg";
import {
	deriveStandard,
	FAILED_MARK,
	TEXT_APPLIED,
} from "#/capabilities/corpus/derive-standard";
import {
	linkPhrases,
	REGISTERED_COLUMNS,
	type RegisteredRow,
	registeredLinks,
} from "#/capabilities/corpus/phrases";
import { RUN_INTERRUPTED } from "#/kernel/run";
import { pool } from "#/platform/db";
import { identityLock, phraseSharedLock, termLock } from "#/platform/db/locks";
import { withTransaction } from "#/platform/db/transaction";
import { upgradeSearchSpecs } from "./upgrade-search-specs";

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

const ARCHIVE_TEXT_IDENTITY =
	"d2de53aae6808004a827648d37124e4e19b638b9d0173368695900827a1ab851";

const commonBefore = [
	"auth_user",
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
	"derive_schedule",
];
export async function importEmployeeArchive(archive: string, retire: boolean) {
	if (!/^[a-z_][a-z_0-9]{0,62}$/.test(archive))
		throw new Error("无效的源 schema 名");
	return withTransaction(async (c) => {
		const target =
			(await c.query<{ name: string }>("select current_schema() as name"))
				.rows[0]?.name ?? "";
		if (!target || target === archive)
			throw new Error("目标库必须使用独立的空 schema");
		const src = ident(archive);
		const tables = await c.query<{ name: string }>(
			"select table_name as name from information_schema.tables where table_schema=$1 and table_type='BASE TABLE' and table_name <> 'schema_migrations'",
			[target],
		);
		for (const { name } of tables.rows) {
			const used = await c.query(
				`select 1 from ${ident(target)}.${ident(name)} limit 1`,
			);
			if (used.rowCount) throw new Error(`目标表 ${name} 已有数据`);
		}
		// 严守全局锁序：identityLock → termLock → phraseSharedLock → 业务行
		await identityLock(c);
		await termLock(c);
		await phraseSharedLock(c);
		const sequences: { table: string; column: string }[] = [];
		async function copy(
			table: string,
			source = table,
			from = "",
			replace: Record<string, string> = {},
		) {
			const dstCols = await columns(c, target, table);
			const srcNames = new Set(
				(await columns(c, archive, source)).map((col) => col.column_name),
			);
			const active = dstCols.filter(
				({ column_name: n }) => n in replace || srcNames.has(n),
			);
			const select = active.map(
				({ column_name: n }) => replace[n] ?? `s.${ident(n)}`,
			);
			for (const col of dstCols)
				if (col.is_identity === "YES")
					sequences.push({ table, column: col.column_name });
			return c.query(`insert into ${ident(target)}.${ident(table)}(${active.map((v) => ident(v.column_name)).join(",")}) overriding system value
				select ${select.join(",")} from ${src}.${ident(source)} s ${from}`);
		}
		for (const table of commonBefore) await copy(table);
		await copy("term", "term", "", { coined: "false" });
		// 理解过程只随理解完的一轮保留；没理解完的旧记录没有运行，页面上按没有完成呈现，可以重试。
		await c.query(
			`create temp table archive_spec on commit drop as
			select id, case when spec ? 'query' then spec->'query' else spec end as spec from ${src}.search_turn`,
		);
		const queries = await upgradeSearchSpecs(c, {
			table: "archive_spec",
			retire,
		});
		await copy("search_turn", "search_turn", "join archive_spec q using(id)", {
			spec: "q.spec",
			trace:
				"case when s.raw_text is not null and s.spec is not null then s.trace end",
		});
		await c.query(
			`create temp table archive_task on commit drop as select id,gen_random_uuid()::text as run_id from ${src}.task_run`,
		);
		await c.query(`insert into run(id,kind,subject_id,status,lease_until,error,created_at,finished_at)
			select m.run_id,s.kind,s.kind,
				case when s.finished_at is not null and s.error is null then 'done' else 'failed' end,
				coalesce(s.finished_at,s.started_at),
				case when s.finished_at is null then '${RUN_INTERRUPTED}' else s.error end,
				s.started_at,coalesce(s.finished_at,s.started_at)
			from ${src}.task_run s join archive_task m using(id)`);
		await c.query(`insert into run_event(run_id,seq,type,payload)
			select m.run_id,line.at,'log',to_jsonb(line.text)
			from ${src}.task_run s join archive_task m using(id)
			cross join lateral unnest(s.log) with ordinality as line(text,at)`);
		await copy("task_run", "task_run", "join archive_task m using(id)", {
			run_id: "m.run_id",
			trigger: "null",
			processed: "null",
			request_event_id: "null",
		});
		await c.query(`create temp table archive_person on commit drop as select emp_id,gen_random_uuid()::text as person_id from
			(select emp_id from ${src}.employee union select emp_id from ${src}.audit_event where emp_id is not null) u`);
		await c.query("create unique index on archive_person(emp_id)");
		const linked = "join archive_person m using(emp_id)";
		const HRIS_SOURCE =
			"(select f.id from profile_source f where f.person_id=m.person_id and f.source_kind='hris')";
		const people = await copy("person", "employee", linked, {
			person_id: "m.person_id",
			is_employee: "true",
		});
		const empCols = new Set(
			(await columns(c, archive, "employee")).map((col) => col.column_name),
		);
		await c.query(`insert into profile_source(person_id,source_kind,visibility,org_path,active,captured_day,
				name,education_level,education_rank,school,major,graduation_year,school_tier,overseas_educated,recruitment)
			select m.person_id,'hris','org',s.cur_dept_path,true,(now() at time zone 'UTC')::date,
				s.name,s.education_level,s.education_rank,s.school,${empCols.has("major") ? "s.major" : "''"},${empCols.has("graduation_year") ? "s.graduation_year" : "null"},s.school_tier,s.overseas_educated,s.recruitment
			from ${src}.employee s ${linked}`);
		await copy("employment", "employee", linked, {
			person_id: "m.person_id",
			source_id: HRIS_SOURCE,
		});
		await c.query(
			"insert into person_identity(source_id,person_id,kind,value) select source_id,person_id,'emp_id',emp_id from employment",
		);
		const work = await copy("experience", "experience", linked, {
			person_id: "m.person_id",
			source_id: HRIS_SOURCE,
			extract_applied: "null",
			align_applied: "null",
		});
		await copy("employee_record", "employee_record", linked, {
			person_id: "m.person_id",
		});
		// 只搬技能：登记的说法在编号续上之后按现在的规则重连，旧库里存成说法的简历原文不带过来。
		await copy(
			"phrase",
			"phrase",
			`where exists(select from ${src}.experience_phrase ep where ep.phrase_id=s.id and ep.route='skill')`,
		);
		await copy(
			"experience_phrase",
			"experience_phrase",
			"where s.route='skill'",
		);
		// 旧库的解析结果没有结论可搬，水位记成当前语义版本下的旧结果：不重新问模型，--refresh-* 时再按新版本取结论。
		const standard = await deriveStandard(c);
		await c.query(
			`update experience e set
				extract_applied=case
					when source.model_processed then $1 || case when source.unanswered and source.uses_description then '${FAILED_MARK}' else '' end
					when source.indexed then '${TEXT_APPLIED}' end,
				align_applied=case when source.model_processed
					then $3 || case when source.unanswered and not source.uses_description then '${FAILED_MARK}' else '' end end
			from (
				select old.id, old.unanswered,
					old.derived_identity <> $2 as model_processed,
					old.derived_identity is not null or coalesce(p.has_phrases, false) as indexed,
					coalesce(p.uses_description, false) as uses_description
				from ${src}.experience old
				left join (
					select experience_id, true as has_phrases, bool_or(route='description') as uses_description
					from ${src}.experience_phrase group by experience_id
				) p on p.experience_id=old.id
			) source where e.id=source.id`,
			[
				`${standard.extract.current}legacy`,
				ARCHIVE_TEXT_IDENTITY,
				`${standard.align.current}legacy`,
			],
		);
		const auditCols = new Set(
			(await columns(c, archive, "audit_event")).map((col) => col.column_name),
		);
		const audits = await copy(
			"audit_event",
			"audit_event",
			"left join archive_person m using(emp_id)",
			{
				person_ids:
					"case when m.person_id is not null then array[m.person_id] end",
				...(!auditCols.has("channel") && {
					channel:
						"case when s.action = 'derive-read' then null when s.user_id is null then 'system' else 'ui' end",
				}),
			},
		);
		for (const { table, column } of sequences) {
			await c.query(
				`select setval(pg_get_serial_sequence($1,$2),coalesce(max(${ident(column)}),1),count(*)>0) from ${ident(table)}`,
				[`${target}.${table}`, column],
			);
		}
		const { rows: registered } = await c.query<RegisteredRow>(
			`select ${REGISTERED_COLUMNS.join(",")} from experience`,
		);
		await linkPhrases(c, registeredLinks(registered));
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
		const { positionals, values } = parseArgs({
			allowPositionals: true,
			options: { "drop-unsupported": { type: "boolean", default: false } },
		});
		const [source] = positionals;
		if (!source)
			throw new Error(
				"用法：bun run db:import-employees 旧库的只读源schema [--drop-unsupported]",
			);
		console.log(
			await importEmployeeArchive(source, values["drop-unsupported"]),
		);
	} finally {
		await pool.end();
	}
}
