import "@tanstack/react-start/server-only";
import type { PoolClient } from "pg";
import { type PersonRole, roleLine } from "#/kernel/person-status";
import { employeeNumber, shortSurname } from "#/kernel/pii-mention";
import { escapeLike } from "#/kernel/sql";
import type { Actor } from "#/platform/auth/access";
import { PERSON_ROLE, roleMatches } from "#/platform/db/person-role";
import { asReader } from "#/platform/db/snapshot";

export type CardRow = PersonRole & {
	personId: string;
	name: string;
	ownerName: string;
	touchIntent: string | null;
	nextFollowUpAt: string | null;
};

type Clues = { company?: string; role?: string; terms?: string[] };
type Match = CardRow & { total?: number; ownerId?: string | null };

function contains(value: string) {
	return `%${escapeLike(value.trim())}%`;
}

function matches(pattern: string) {
	return `(p.name ilike ${pattern} or p.emp_id ilike ${pattern} or ${roleMatches(pattern)})`;
}

/** 工号有明确标签时只查相同工号，简称和补充线索在截断结果之前一起匹配。 */
async function cards(
	c: Pick<PoolClient, "query">,
	q: string,
	limit: number,
	clues?: Clues,
) {
	const employee = clues && employeeNumber(q);
	const needle = employee ?? q.trim();
	const surname = clues && shortSurname(needle);
	const args = [contains(needle), needle, limit];
	const bind = (value: string) => `$${args.push(value)}`;
	let where = employee ? "p.emp_id=$2" : matches("$1");
	if (surname) where = `(${where} or p.name ilike ${bind(`${surname}%`)})`;
	if (clues?.company)
		where += ` and p.recent_company ilike ${bind(contains(clues.company))}`;
	if (clues?.role) {
		const role = bind(contains(clues.role));
		where += ` and (p.recent_title ilike ${role} or p.cur_title ilike ${role} or p.cur_dept ilike ${role})`;
	}
	for (const term of clues?.terms ?? [])
		where += ` and ${matches(bind(contains(term)))}`;
	const { rows } = await c.query<Match>(
		`select p.person_id as "personId",p.name,${PERSON_ROLE},p.owner_name as "ownerName",
		 p.touch_intent as "touchIntent",p.next_follow_up_at::text as "nextFollowUpAt"
		 ${clues ? ',p.owner_id as "ownerId",count(*) over()::int as total' : ""}
		 from person_card p where ${where}
		 order by (p.name=$2 or p.emp_id=$2) desc nulls last,(p.name ilike $1) desc,p.name,p.person_id limit $3`,
		args,
	);
	return rows;
}

export function searchPersonCards(
	c: Pick<PoolClient, "query">,
	q: string,
	limit: number,
): Promise<CardRow[]> {
	return cards(c, q, limit);
}

export async function findPersonCards(
	c: Pick<PoolClient, "query">,
	q: string,
	limit: number,
	clues: Clues = {},
) {
	const rows = await cards(c, q, limit, clues);
	const total = rows[0]?.total ?? 0;
	return { rows, total, hasMore: total > rows.length };
}

/** 工作台返回的人员卡片；外部人才库字段只在账号能查看外部人才库时给出。 */
export const cardOf = (row: Match, actor: Actor) => ({
	personId: row.personId,
	name: row.name,
	role: roleLine(row),
	...(actor.abilities["pool:read"]
		? {
				talentType: row.talentType,
				ownerName: row.ownerName || null,
				...(actor.auth.kind === "session" && row.ownerId
					? { ownerId: row.ownerId }
					: {}),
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
