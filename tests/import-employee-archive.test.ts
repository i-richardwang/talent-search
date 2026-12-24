import assert from "node:assert/strict";
import { after, describe, test } from "node:test";
import { Client } from "pg";
import { isolatedDatabase } from "../scripts/evaluation/database";
import { tempSchema } from "../scripts/evaluation/schema-name";

const base = process.env.DATABASE_URL;
if (!base) throw new Error("DATABASE_URL 未配置");

const isolated = await isolatedDatabase(base);
const archive = tempSchema();
process.env.DATABASE_URL = isolated.url;
process.env.TALENT_CATALOG_SCHEMA = isolated.catalog;

const { pool } = await import("#/platform/db");
const { importEmployeeArchive } = await import(
	"../scripts/import-employee-archive"
);

const admin = new Client({ connectionString: base });
await admin.connect();

after(async () => {
	await pool.end();
	try {
		await admin.query(`drop schema if exists "${archive}" cascade`);
	} finally {
		await admin.end();
		await isolated.close();
	}
});

describe("旧员工库归档导入", () => {
	test("目标库经 db:migrate 建好（含 schema_migrations）、旧库 term 无 coined 且含 description 边时可完整导入", async () => {
		const dst = `"${isolated.schema}"`;
		const src = `"${archive}"`;
		await admin.query(`create schema ${src}`);
		const same = [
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
			"search_turn",
			"phrase",
		];
		for (const table of same)
			await admin.query(
				`create table ${src}."${table}" (like ${dst}."${table}" including defaults including generated)`,
			);

		await admin.query(`
			create table ${src}.term (like ${dst}.term including defaults);
			alter table ${src}.term drop column coined;

			create table ${src}.experience_phrase (like ${dst}.experience_phrase including defaults);

			create table ${src}.task_run (like ${dst}.task_run including defaults);
			alter table ${src}.task_run
				add column finished_at timestamptz,
				add column error text,
				add column log text[] not null default '{}';

			create table ${src}.employee (like ${dst}.employment including defaults);
			alter table ${src}.employee
				add column name text not null default '',
				add column cur_dept_path text not null default '',
				add column education_level text not null default '',
				add column education_rank integer,
				add column school text not null default '',
				add column major text not null default '',
				add column graduation_year integer,
				add column school_tier text not null default '',
				add column overseas_educated boolean,
				add column recruitment text not null default '',
				add column updated_at timestamptz not null default now();

			create table ${src}.experience (like ${dst}.experience including defaults including generated);
			alter table ${src}.experience
				add column emp_id text not null default '',
				add column derived_identity text,
				add column unanswered boolean not null default false;

			create table ${src}.employee_record (like ${dst}.employee_record including defaults);
			alter table ${src}.employee_record add column emp_id text not null default '';

			create table ${src}.audit_event (like ${dst}.audit_event including defaults);
			alter table ${src}.audit_event add column emp_id text;
		`);

		await admin.query(`
			insert into ${src}.auth_user (id, name, email, username)
				values ('u-1', '合成甲', 'u1@users.invalid', 'u.1');
			insert into ${src}.term (word, canonical, reviewed_at)
				values ('历史词', '历史词', now());
			insert into ${src}.employee (person_id, source_id, emp_id, name, cur_dept, cur_dept_path, cur_title)
				values ('ignored', 'ignored', 'EMP-1', '合成乙', '外卖组', '合成集团>业务中心', '算法工程师');
			insert into ${src}.experience (id, person_id, source_id, emp_id, kind, unemployed, start_date,
				company, department, department_path, title, seq_l1, seq_l2, seq_l3, description, months, derived_identity, unanswered)
			values
				(1, 'ignored', 'ignored', 'EMP-1', 'internal', false, '2024-01-01', '', '外卖组', '合成集团>业务中心', '算法工程师', '技术', '算法', '', '', 12, 'old-id', false),
				(2, 'ignored', 'ignored', 'EMP-1', 'external', false, '2022-01-01', '合成科技', '', '', '后端研发', '', '', '', '旧库原文不应进词典', 12, null, false);
			insert into ${src}.phrase (id, text) values (1, '动态定价'), (2, '旧库原文不应进词典');
			insert into ${src}.experience_phrase (experience_id, route, phrase_id, engagement) values
				(1, 'skill', 1, '主导'),
				(2, 'description', 2, null);
		`);

		const result = await importEmployeeArchive(archive, true);
		assert.equal(result.people, 1);
		assert.equal(result.experiences, 2);

		const terms = await pool.query<{ word: string; coined: boolean }>(
			"select word, coined from term",
		);
		assert.deepEqual(terms.rows, [{ word: "历史词", coined: false }]);

		const links = await pool.query<{
			id: number;
			route: string;
			text: string;
		}>(
			`select ep.experience_id as id, ep.route, p.text
			 from experience_phrase ep join phrase p on p.id = ep.phrase_id
			 order by ep.experience_id, ep.route, p.text`,
		);
		assert.deepEqual(links.rows, [
			{ id: 1, route: "department", text: "合成集团>业务中心>外卖组" },
			{ id: 1, route: "role", text: "技术 · 算法｜算法工程师" },
			{ id: 1, route: "skill", text: "动态定价" },
			{ id: 2, route: "company", text: "合成科技" },
			{ id: 2, route: "title", text: "后端研发" },
		]);

		const phrases = await pool.query<{ text: string }>(
			"select text from phrase where text = '旧库原文不应进词典'",
		);
		assert.deepEqual(phrases.rows, [], "旧库原文说法不带进新词典");
	});
});
