import "@tanstack/react-start/server-only";
import { sql } from "drizzle-orm";
import type { PoolClient } from "pg";
import { corpusTransaction } from "#/corpus/session";
import { asReader, type DbExecutor } from "#/db/snapshot";
import { TOUCH_ORDER } from "#/db/touch-order";
import { type Touch, touchSchema } from "#/ingestion/touch";

const CONTACTABLE_PEOPLE = `select m.person_id from pool_member m where
 not exists(select from visible_employment h where h.person_id=m.person_id)`;

const ACTIVE_VIEWER_JOIN =
	"join auth_user viewer on viewer.id=current_setting('talent.scope',true) and viewer.banned is not true";
const CAN_EDIT = `(t.author_id=viewer.id or viewer.role='admin') and t.person_id in (${CONTACTABLE_PEOPLE})`;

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
	personId: string,
	input: Touch,
) {
	const t = touchSchema.parse(input);
	await lockAccount(c, user);
	const visible = await asReader(c, user, () =>
		c.query(`select 1 from (${CONTACTABLE_PEOPLE}) p where person_id=$1`, [
			personId,
		]),
	);
	if (!visible.rowCount) return false;
	await c.query(
		`insert into person_touch(person_id,author_id,touched_at,intent,next_follow_up_at,notes)
	values($1,$2,$3,$4,$5,$6)`,
		[personId, user, t.touched, t.intent, t.nextFollowUp, t.notes],
	);
	return true;
}
export function addTouch(user: string, personId: string, touch: Touch) {
	return corpusTransaction(async (c) => {
		if (!(await appendTouch(c, user, personId, touch)))
			throw new Error("找不到可登记联系的人才");
	});
}
export function changeTouch(user: string, id: number, input: Touch | null) {
	return corpusTransaction(async (c) => {
		await lockAccount(c, user);
		const allowed = await asReader(c, user, () =>
			c.query(
				`select t.id from person_touch t ${ACTIVE_VIEWER_JOIN} where t.id=$1 and ${CAN_EDIT}`,
				[id],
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
export type TouchEntry = {
	id: number;
	author: string;
	created: string;
	canEdit: boolean;
	touch: Touch;
};

export async function touchesFor(store: DbExecutor, personId: string) {
	const { rows } = await store.execute<TouchEntry>(sql`
		select t.id, coalesce(a.name, '历史记录（作者未登记）') as author,
			(t.created_at at time zone 'UTC')::date::text as created,
			coalesce(${sql.raw(CAN_EDIT)},false) as "canEdit",
			jsonb_build_object('touched',t.touched_at,'intent',t.intent,
				'nextFollowUp',t.next_follow_up_at,'notes',t.notes) as touch
		from person_touch t ${sql.raw(ACTIVE_VIEWER_JOIN)} left join auth_user a on a.id=t.author_id
		where t.person_id=${personId} order by ${sql.raw(TOUCH_ORDER)}`);
	return rows;
}
