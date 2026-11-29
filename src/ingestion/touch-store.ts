import "@tanstack/react-start/server-only";
import type { PoolClient } from "pg";
import { corpusTransaction } from "#/corpus/session";
import { asReader, withReadSnapshot } from "#/db/snapshot";
import { type Touch, touchSchema } from "./touch";
import { TOUCH_ORDER } from "./touch-order";

const writablePerson = `select m.person_id from pool_member m where
 not exists(select from visible_employment h where h.person_id=m.person_id)`;

// 账号管理先锁账号再改组织范围、角色或停用状态；写入联系时保持同一授权直到提交。
async function lockAccount(c: PoolClient, user: string) {
	const active = await c.query(
		"select id from auth_user where id=$1 and banned is not true for share",
		[user],
	);
	if (!active.rowCount) throw new Error("账号不可用");
}
export async function appendTouch(
	c: PoolClient,
	user: string,
	person: string,
	input: Touch,
) {
	const t = touchSchema.parse(input);
	await lockAccount(c, user);
	const visible = await asReader(c, user, () =>
		c.query(`select 1 from (${writablePerson}) p where person_id=$1`, [person]),
	);
	if (!visible.rowCount) return false;
	await c.query(
		`insert into person_touch(person_id,author_id,touched_at,intent,next_follow_up_at,notes)
	values($1,$2,$3,$4,$5,$6)`,
		[person, user, t.touched, t.intent, t.nextFollowUp, t.notes],
	);
	return true;
}
export function addTouch(user: string, person: string, touch: Touch) {
	return corpusTransaction(async (c) => {
		if (!(await appendTouch(c, user, person, touch)))
			throw new Error("找不到可登记联系的人才");
	});
}
export function changeTouch(user: string, id: number, input: Touch | null) {
	return corpusTransaction(async (c) => {
		await lockAccount(c, user);
		const allowed = await asReader(c, user, () =>
			c.query(
				`select t.id from person_touch t join auth_user u on u.id=$1 and u.banned is not true
			where t.id=$2 and (t.author_id=u.id or u.role='admin') and t.person_id in (${writablePerson})`,
				[user, id],
			),
		);
		if (!allowed.rowCount) throw new Error("找不到可修改的联系记录");
		if (input) {
			const t = touchSchema.parse(input);
			await c.query(
				"update person_touch set touched_at=$2,intent=$3,next_follow_up_at=$4,notes=$5 where id=$1",
				[id, t.touched, t.intent, t.nextFollowUp, t.notes],
			);
		} else await c.query("delete from person_touch where id=$1", [id]);
	});
}
export async function touchesFor(user: string, person: string) {
	return withReadSnapshot(
		{ account: user },
		async (c) =>
			(
				await c.query<
					Touch & {
						id: number;
						author: string;
						created: string;
						canEdit: boolean;
					}
				>(
					`select t.id,coalesce(a.name,'历史记录（作者未登记）') as author,t.touched_at::text as touched,t.intent,
			t.next_follow_up_at::text as "nextFollowUp",t.notes,(t.created_at at time zone 'UTC')::date::text as created,
			(coalesce(t.author_id=$2,false) or coalesce(viewer.role='admin',false)) and t.person_id in (${writablePerson}) as "canEdit"
		from person_touch t left join auth_user a on a.id=t.author_id join auth_user viewer on viewer.id=$2 and viewer.banned is not true
		where t.person_id=$1 order by ${TOUCH_ORDER}`,
					[person, user],
				)
			).rows,
	);
}
