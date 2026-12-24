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
	test("按历史单表版结构建旧库（缺 external_pool_access、coined、major、graduation_year、experience_type 与审计新列）仍可完整导入", async () => {
		const dst = `"${isolated.schema}"`;
		const src = `"${archive}"`;
		await admin.query(`create schema ${src}`);
		const same = [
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
			create table ${src}.auth_user (like ${dst}.auth_user including defaults);
			alter table ${src}.auth_user drop column external_pool_access;

			create table ${src}.term (like ${dst}.term including defaults);
			alter table ${src}.term drop column coined;

			create table ${src}.experience_phrase (like ${dst}.experience_phrase including defaults);

			create table ${src}.task_run (like ${dst}.task_run including defaults);
			alter table ${src}.task_run
				drop column run_id,
				drop column trigger,
				drop column processed,
				drop column request_event_id,
				add column finished_at timestamptz,
				add column error text,
				add column log text[] not null default '{}';

			create table ${src}.employee (like ${dst}.employment including defaults);
			alter table ${src}.employee
				drop column person_id,
				drop column source_id,
				add column name text not null default '',
				add column cur_dept_path text not null default '',
				add column education_level text not null default '',
				add column education_rank integer,
				add column school text not null default '',
				add column school_tier text not null default '',
				add column overseas_educated boolean,
				add column recruitment text not null default '';

			create table ${src}.experience (like ${dst}.experience including defaults);
			alter table ${src}.experience
				drop column person_id,
				drop column source_id,
				drop column experience_type,
				drop column extract_applied,
				drop column align_applied,
				drop column content_key,
				drop column derive_input_key,
				add column emp_id text not null default '',
				add column derived_identity text,
				add column unanswered boolean not null default false;

			create table ${src}.employee_record (like ${dst}.employee_record including defaults);
			alter table ${src}.employee_record
				drop column person_id,
				add column emp_id text not null default '';

			create table ${src}.audit_event (like ${dst}.audit_event including defaults);
			alter table ${src}.audit_event
				drop column person_ids,
				drop column channel,
				drop column token_id,
				drop column resource_type,
				drop column resource_id,
				drop column access_day,
				add column emp_id text;
		`);

		await admin.query(`
			insert into ${src}.auth_user (id, name, email, username)
				values ('u-1', '合成甲', 'u1@users.invalid', 'u.1');
			insert into ${src}.term (word, canonical, reviewed_at)
				values ('历史词', '历史词', now());
			insert into ${src}.employee (emp_id, name, cur_dept, cur_dept_path, cur_title)
				values ('EMP-1', '合成乙', '外卖组', '合成集团>业务中心', '算法工程师');
			insert into ${src}.experience (id, emp_id, kind, unemployed, start_date,
				company, department, department_path, title, seq_l1, seq_l2, seq_l3, description, months, derived_identity, unanswered)
			values
				(1, 'EMP-1', 'internal', false, '2024-01-01', '', '外卖组', '合成集团>业务中心', '算法工程师', '技术', '算法', '', '', 12, 'old-id', false),
				(2, 'EMP-1', 'external', false, '2022-01-01', '合成科技', '', '', '后端研发', '', '', '', '旧库原文不应进词典', 12, null, false);
			insert into ${src}.phrase (id, text) values (1, '动态定价'), (2, '旧库原文不应进词典');
			insert into ${src}.experience_phrase (experience_id, route, phrase_id, engagement) values
				(1, 'skill', 1, '主导'),
				(2, 'description', 2, null);
			insert into ${src}.task_run (id, kind, started_at, finished_at, log)
				values (1, 'derive', now(), now(), array['已完成']);
			insert into ${src}.audit_event (id, user_id, action, emp_id, text, account_id) values
				(1, 'u-1', 'view', 'EMP-1', null, null),
				(2, 'u-1', 'search', null, '算法', null),
				(3, null, 'derive-read', 'EMP-1', null, null),
				(4, null, 'create-account', null, null, 'u-1');
		`);

		const result = await importEmployeeArchive(archive, true);
		assert.equal(result.people, 1);
		assert.equal(result.experiences, 2);
		assert.equal(result.audits, 4);

		const users = await pool.query<{
			id: string;
			external_pool_access: string;
		}>("select id, external_pool_access from auth_user");
		assert.deepEqual(users.rows, [
			{ id: "u-1", external_pool_access: "operate" },
		]);

		const profiles = await pool.query<{
			major: string;
			graduation_year: number | null;
		}>("select major, graduation_year from profile_source");
		assert.deepEqual(profiles.rows, [{ major: "", graduation_year: null }]);

		const terms = await pool.query<{ word: string; coined: boolean }>(
			"select word, coined from term",
		);
		assert.deepEqual(terms.rows, [{ word: "历史词", coined: false }]);

		const audits = await pool.query<{
			id: number;
			action: string;
			channel: string | null;
		}>("select id, action, channel from audit_event order by id");
		assert.deepEqual(audits.rows, [
			{ id: 1, action: "view", channel: "ui" },
			{ id: 2, action: "search", channel: "ui" },
			{ id: 3, action: "derive-read", channel: null },
			{ id: 4, action: "create-account", channel: "system" },
		]);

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
