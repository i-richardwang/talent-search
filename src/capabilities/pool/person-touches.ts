import "@tanstack/react-start/server-only";
import { sql } from "drizzle-orm";
import type { PoolClient } from "pg";
import {
	protectedOwnerRefusal,
	type TouchTakeover,
	takeoverNeedsConfirm,
} from "#/kernel/candidates";
import { type Touch, touchSchema } from "#/kernel/touch";
import { CAN_OPERATE_POOL, isAdminSql } from "#/platform/db/access";
import { corpusTransaction } from "#/platform/db/corpus-session";
import {
	asReader,
	type DbExecutor,
	lockPoolOperator,
	withReadSnapshot,
} from "#/platform/db/snapshot";
import { TOUCH_ORDER } from "#/platform/db/touch-order";
import { assertModuleEnabled } from "#/platform/runtime/deployment";

export const CONTACTABLE_PEOPLE = `select s.person_id from profile_source s where s.visibility is not null
 and not exists(select from visible_employment h where h.person_id=s.person_id)`;

/** 当前账号能为此人登记联系：外部候选人对其可见且账号可维护外部人才库。 */
export async function assertTouchable(user: string, personId: string) {
	assertModuleEnabled("pool");
	const visible = await withReadSnapshot({ account: user }, (c) =>
		c.query(
			`select 1 from (${CONTACTABLE_PEOPLE}) p join auth_user u on u.id = $2 and ${CAN_OPERATE_POOL} where p.person_id = $1`,
			[personId, user],
		),
	);
	if (!visible.rowCount) throw new Error("找不到可登记联系的人才");
}

const ACTIVE_VIEWER_JOIN =
	"join auth_user u on u.id = current_setting('talent.scope', true) and u.banned is not true";
const CAN_EDIT = `${CAN_OPERATE_POOL} and (t.author_id = u.id or ${isAdminSql("u")}) and t.person_id in (${CONTACTABLE_PEOPLE})`;

/** 保护期按登记前状态判断，须先读 person_card 再写入新联系。 */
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
		takeover !== "confirm" &&
		takeoverNeedsConfirm(
			{ ownerId: card.ownerId, ownerProtected: card.protected },
			{ id: user, admin: actor.admin },
		)
	)
		throw new Error(protectedOwnerRefusal(card.ownerName));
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
export async function addTouch(
	user: string,
	personId: string,
	touch: Touch,
	takeover?: TouchTakeover,
) {
	assertModuleEnabled("pool");
	return corpusTransaction(async (c) => {
		if (!(await appendTouch(c, user, personId, touch, takeover)))
			throw new Error("找不到可登记联系的人才");
	});
}
export async function changeTouch(
	user: string,
	id: number,
	input: Touch | null,
) {
	assertModuleEnabled("pool");
	return corpusTransaction(async (c) => {
		await lockPoolOperator(c, user);
		const {
			rows: [row],
		} = await asReader(c, user, () =>
			c.query<{ personId: string }>(
				`select t.person_id as "personId" from person_touch t ${ACTIVE_VIEWER_JOIN} where t.id=$1 and ${CAN_EDIT}`,
				[id],
			),
		);
		if (!row) throw new Error("找不到可修改的联系记录");
		if (input) {
			const t = touchSchema.parse(input);
			await c.query(
				"update person_touch set touched_at=$2,intent=$3,next_follow_up_at=$4,notes=$5 where id=$1",
				[id, t.touched, t.intent, t.nextFollowUp, t.notes],
			);
		} else await c.query("delete from person_touch where id=$1", [id]);
		return row.personId;
	});
}
/** 本人可改的一条联系记录；须在已声明账号范围的读取上下文内调用。 */
export async function editableTouch(c: Pick<PoolClient, "query">, id: number) {
	const {
		rows: [row],
	} = await c.query<{ personId: string; touch: Touch }>(
		`select t.person_id as "personId",jsonb_build_object('touched',t.touched_at,'intent',t.intent,
			'nextFollowUp',t.next_follow_up_at,'notes',t.notes) as touch
		 from person_touch t ${ACTIVE_VIEWER_JOIN} where t.id=$1 and ${CAN_EDIT}`,
		[id],
	);
	return row ?? null;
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
