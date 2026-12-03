import "@tanstack/react-start/server-only";
import { sql } from "drizzle-orm";
import type { PoolClient } from "pg";
import { corpusTransaction } from "#/corpus/session";
import { CAN_OPERATE_POOL } from "#/db/pool-access";
import { asReader, type DbExecutor, lockPoolOperator } from "#/db/snapshot";
import { TOUCH_ORDER } from "#/db/touch-order";
import { type Touch, touchSchema } from "#/ingestion/touch";
import type { TouchTakeover } from "#/lib/talent-pool";

export const CONTACTABLE_PEOPLE = `select m.person_id from pool_member m where
 not exists(select from visible_employment h where h.person_id=m.person_id)`;

const ACTIVE_VIEWER_JOIN =
	"join auth_user u on u.id = current_setting('talent.scope', true) and u.banned is not true";
const CAN_EDIT = `${CAN_OPERATE_POOL} and (t.author_id = u.id or u.role = 'admin') and t.person_id in (${CONTACTABLE_PEOPLE})`;

/**
 * 登记一条联系。候选人没有跟进人时由登记人负责；已归属他人时只在登记人选择接管时转给登记人，
 * 保护期内须确认已沟通（`confirm`），管理员不受此限。保护期按登记前的状态判断。
 */
export async function appendTouch(
	c: PoolClient,
	user: string,
	personId: string,
	input: Touch,
	takeover?: TouchTakeover,
) {
	const t = touchSchema.parse(input);
	const actor = await lockPoolOperator(c, user);
	const {
		rows: [card],
	} = await asReader(c, user, () =>
		c.query<{ ownerId: string | null; ownerName: string; protected: boolean }>(
			`select owner_id as "ownerId",owner_name as "ownerName",owner_protected as protected
 from person_card where person_id=$1 and person_id in (${CONTACTABLE_PEOPLE})`,
			[personId],
		),
	);
	if (!card) return false;
	const takingOver =
		takeover !== undefined && card.ownerId !== null && card.ownerId !== user;
	if (
		takingOver &&
		card.protected &&
		actor.role !== "admin" &&
		takeover !== "confirm"
	)
		throw new Error(
			`${card.ownerName} 正处于近期跟进保护期，请确认沟通后再接管`,
		);
	await c.query(
		`insert into person_touch(person_id,author_id,touched_at,intent,next_follow_up_at,notes)
	values($1,$2,$3,$4,$5,$6)`,
		[personId, user, t.touched, t.intent, t.nextFollowUp, t.notes],
	);
	await c.query(
		`insert into person_owner(person_id, owner_id) values($1, $2) on conflict(person_id) do ${
			takingOver
				? "update set owner_id=excluded.owner_id,assigned_at=excluded.assigned_at"
				: "nothing"
		}`,
		[personId, user],
	);
	return true;
}
export function addTouch(
	user: string,
	personId: string,
	touch: Touch,
	takeover?: TouchTakeover,
) {
	return corpusTransaction(async (c) => {
		if (!(await appendTouch(c, user, personId, touch, takeover)))
			throw new Error("找不到可登记联系的人才");
	});
}
export function changeTouch(user: string, id: number, input: Touch | null) {
	return corpusTransaction(async (c) => {
		await lockPoolOperator(c, user);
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
