import type { Pool } from "pg";
import { OWNER } from "./fixture";

export const PUBLIC_POOL = "pool-iv-public";
export const TECH_POOL = "pool-iv-tech";
export const USER_TECH = "user-iv-tech";
export const USER_OTHER = "user-iv-other";
export const USER_COE = "user-iv-coe";

export async function seedRecruitingScope(pool: Pool) {
	await pool.query(
		"insert into account_scope(user_id, org_path) values ($1, '示例科技')",
		[OWNER],
	);
	await pool.query(
		`insert into auth_user(id, name, email, username, role, external_pool_access) values
		 ($1, '技术读者', 'iv-tech@test.invalid', 'iv_tech', 'user', 'read'),
		 ($2, '产品读者', 'iv-other@test.invalid', 'iv_other', 'user', 'read'),
		 ($3, '纯内部COE', 'iv-coe@test.invalid', 'iv_coe', 'user', 'none')`,
		[USER_TECH, USER_OTHER, USER_COE],
	);
	await pool.query(
		`insert into account_scope(user_id, org_path) values
		 ($1, '示例科技>技术中心'),
		 ($2, '示例科技>产品中心'),
		 ($3, '示例科技')`,
		[USER_TECH, USER_OTHER, USER_COE],
	);
	await pool.query(
		`insert into talent_pool(id, name, visibility, org_path, created_by) values
		 ($1, '公共招聘池', 'public', null, $3),
		 ($2, '技术定向池', 'org', '示例科技>技术中心', $3)`,
		[PUBLIC_POOL, TECH_POOL, OWNER],
	);
	await pool.query(
		`insert into person(person_id, name, school, major, graduation_year, education_level, education_rank, school_tier, overseas_educated)
		 values ('EMP-1', '已入职算法员工', '明德大学', '计算机科学', 2021, '硕士', 4, '985', false)`,
	);
	await pool.query(
		`insert into employment(person_id, emp_id, cur_dept, cur_dept_path, cur_title, cur_level, cur_level_band, cur_level_rank, recruitment)
		 values ('EMP-1', 'E9901', '算法部', '示例科技>技术中心>算法部', '高级算法工程师', 'P7', 'P7', 7, '社招')`,
	);
	await pool.query(
		`insert into profile_source(person_id, source_kind) values ('EMP-1', 'hris')`,
	);
}
