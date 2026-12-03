/**
 * `person_card p` 上一个人的任职字段，列名即 `lib/person-status.ts` 的 `PersonRole`。展示或导出人的
 * 名单和快查都选这一份，原样给出，由页面按人才类型取用（`roleOf`）。
 */
export const PERSON_ROLE = `p.talent_type as "talentType",p.cur_dept as "curDept",p.cur_title as "curTitle",
 p.cur_level as "curLevel",p.recent_company as "recentCompany",p.recent_title as "recentTitle"`;

/** 按名字下面那一行（`roleLine`）写出的部门、岗位或公司找人：员工找现任的，外部候选人找最近一份工作。 */
export function roleMatches(pattern: string) {
	return `(case when p.talent_type='外部候选人'
 then p.recent_company ilike ${pattern} or p.recent_title ilike ${pattern}
 else p.cur_dept ilike ${pattern} or p.cur_title ilike ${pattern} end)`;
}
