import type { Pool } from "pg";
import { addEmployee, OWNER } from "./fixture";

export const TECH_ORG = "示例科技>技术中心";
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
	await addEmployee({
		personId: "EMP-1",
		name: "已入职算法员工",
		empId: "E9901",
		org: "示例科技>技术中心>算法部",
		dept: "算法部",
		title: "高级算法工程师",
		level: "P7",
		levelRank: 7,
		recruitment: "社招",
		school: "明德大学",
		major: "计算机科学",
		graduationYear: 2021,
		education: "硕士",
		educationRank: 4,
		schoolTier: "985",
		overseasEducated: false,
	});
}
