/** person_card 任职展示列片段，字段名与 kernel/person-status.ts 的 PersonRole 对齐。 */
export const PERSON_ROLE = `p.talent_type as "talentType",p.cur_dept as "curDept",p.cur_title as "curTitle",
 p.cur_level as "curLevel",p.recent_company as "recentCompany",p.recent_title as "recentTitle"`;

export function roleMatches(pattern: string) {
	return `(p.recent_company ilike ${pattern} or p.recent_title ilike ${pattern}
 or p.cur_dept ilike ${pattern} or p.cur_title ilike ${pattern})`;
}
