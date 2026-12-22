import "@tanstack/react-start/server-only";
import type { Contacts } from "#/kernel/contact";
import { blindRedactor } from "#/kernel/redaction";
import { pool } from "#/platform/db";

export type Redact = (text: string) => string;

/**
 * 交给看不到人名的一方之前遮掉本人身份，每人一个遮蔽函数，只交出函数、不交出登记值。
 * 按全库的资料取别名、工号与联系方式，不随查看者裁剪：另一份他看不到的资料里的旧名，
 * 照样可能写在他看得到的经历原文里；结论又由所有人共用，发出去的文字也不能因人而异。
 * 另取一条连接读，须在快照事务结束之后调用，否则并发的调用方会互相占满连接池。
 * 没有任何资料的人不在返回里，调用方不得送出他的文字。
 */
export async function blindRedactors(
	personIds: readonly string[],
): Promise<Map<string, Redact>> {
	const people = [...new Set(personIds)];
	if (!people.length) return new Map();
	const { rows } = await pool.query<{
		person_id: string;
		names: string[];
		contacts: Partial<Contacts>[];
		emp_id: string | null;
	}>(
		`select src.person_id, array_agg(distinct src.name) as names,
			coalesce(jsonb_agg(distinct src.contacts) filter (where src.contacts is not null), '[]') as contacts,
			(select m.emp_id from employment m where m.person_id=src.person_id) as emp_id
		 from profile_source src where src.person_id=any($1::text[]) group by src.person_id`,
		[people],
	);
	return new Map(
		rows.map(({ person_id, names, contacts, emp_id }) => [
			person_id,
			blindRedactor({ contacts, empId: emp_id, names, personId: person_id }),
		]),
	);
}
