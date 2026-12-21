import "@tanstack/react-start/server-only";
import type { PoolClient } from "pg";
import { type PersonRole, roleLine } from "#/kernel/person-status";
import { escapeLike } from "#/kernel/sql";
import { PERSON_ROLE, roleMatches } from "#/platform/db/person-role";
import { asReader } from "#/platform/db/snapshot";

export type CardRow = PersonRole & {
	personId: string;
	name: string;
	ownerName: string;
	touchIntent: string | null;
	nextFollowUpAt: string | null;
};

/**
 * 按姓名、工号、公司、部门或岗位查人：完全同名或同工号排最前，再按姓名命中、姓名排序。
 * 须在已声明读取范围的快照内调用；全局查找与工作台查人共用这一口径。
 */
export async function searchPersonCards(
	c: Pick<PoolClient, "query">,
	q: string,
	limit: number,
): Promise<CardRow[]> {
	const needle = q.trim();
	const pattern = `%${escapeLike(needle)}%`;
	const { rows } = await c.query<CardRow>(
		`select p.person_id as "personId",p.name,${PERSON_ROLE},p.owner_name as "ownerName",
		 p.touch_intent as "touchIntent",p.next_follow_up_at::text as "nextFollowUpAt"
		 from person_card p where p.name ilike $1 or p.emp_id ilike $1 or ${roleMatches("$1")}
		 order by (p.name=$2 or p.emp_id=$2) desc,(p.name ilike $1) desc,p.name,p.person_id limit $3`,
		[pattern, needle, limit],
	);
	return rows;
}

/** 工作台返回的人员卡片；外部人才库字段只在账号能查看外部人才库时给出。 */
export const cardOf = (row: CardRow, { pool }: { pool: boolean }) => ({
	personId: row.personId,
	name: row.name,
	role: roleLine(row),
	...(pool
		? {
				talentType: row.talentType,
				ownerName: row.ownerName || null,
				touchIntent: row.touchIntent,
				nextFollowUpAt: row.nextFollowUpAt,
			}
		: {}),
});

/** 写操作里指明对象用：账号看得到这个人时给「姓名（任职）」，看不到时只有编号。 */
export async function personLabelIn(
	c: PoolClient,
	account: string,
	personId: string,
): Promise<string> {
	const {
		rows: [p],
	} = await asReader(c, account, () =>
		c.query<PersonRole & { name: string }>(
			`select p.name,${PERSON_ROLE} from person_card p where p.person_id=$1`,
			[personId],
		),
	);
	if (!p) return personId;
	const role = roleLine(p);
	return role ? `${p.name}（${role}）` : p.name;
}
