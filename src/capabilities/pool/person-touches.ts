import "@tanstack/react-start/server-only";
import { sql } from "drizzle-orm";
import type { PoolClient } from "pg";
import {
	protectedOwnerWarning,
	type TouchTakeover,
	takeoverNeedsConfirm,
} from "#/kernel/candidates";
import { DomainError } from "#/kernel/errors";
import type { PersonRole } from "#/kernel/person-status";
import type { TouchEntry } from "#/kernel/touch";
import { type Touch, touchSchema } from "#/kernel/touch";
import { CAN_OPERATE_POOL, isAdminSql } from "#/platform/db/access";
import { PERSON_ROLE } from "#/platform/db/person-role";
import {
	asReader,
	type DbExecutor,
	lockPoolOperator,
	withReadSnapshot,
} from "#/platform/db/snapshot";
import { TOUCH_ORDER } from "#/platform/db/touch-order";
import { withTransaction } from "#/platform/db/transaction";
import { assertModuleEnabled } from "#/platform/runtime/deployment";

// 在职与否取全公司口径：看不到某位在职员工的人事资料，也不能把他当外部候选人跟进。
export const CONTACTABLE_PEOPLE = `select s.person_id from profile_source s join person hired on hired.person_id=s.person_id
 where s.source_kind<>'hris' and not hired.is_employee`;

/** 当前账号能为此人登记联系：外部候选人对其可见且账号可维护外部人才库。 */
export async function assertTouchable(user: string, personId: string) {
	assertModuleEnabled("pool");
	const visible = await withReadSnapshot({ account: user }, (c) =>
		c.query(
			`select 1 from (${CONTACTABLE_PEOPLE}) p join auth_user u on u.id = $2 and ${CAN_OPERATE_POOL} where p.person_id = $1`,
			[personId, user],
		),
	);
	if (!visible.rowCount) throw new DomainError("找不到可登记联系的人才");
}

const ACTIVE_VIEWER_JOIN =
	"join auth_user u on u.id = current_setting('talent.scope', true) and u.banned is not true";
const CAN_EDIT = `${CAN_OPERATE_POOL} and (t.author_id = u.id or ${isAdminSql("u")}) and t.person_id in (${CONTACTABLE_PEOPLE})`;

/** 这位人员不能登记联系：看不到、在职，或没有外部资料。 */
export class NotContactable extends DomainError {}

/**
 * 改跟进人之前先锁住这些人：现状要在锁里读，否则读完到写入之间别人刚认领的保护期会被当成没有。
 * 锁人而不锁跟进记录，还没有跟进人时也锁得住；按编号取，两批人有重合时不会互等。
 */
export async function lockFollowing(c: PoolClient, people: readonly string[]) {
	await c.query(
		"select from person where person_id=any($1::text[]) order by person_id for no key update",
		[people],
	);
}

export type TouchSubject = PersonRole & {
	personId: string;
	name: string;
	contactable: boolean;
	ownerId: string | null;
	ownerName: string;
	ownerProtected: boolean;
	touchIntent: string;
	nextFollowUpAt: string | null;
};

export type TouchRecorded = {
	/** 登记前的情况，保护期与前后对比都按它算。 */
	subject: TouchSubject;
	/** 这次登记后跟进人变成了操作人：无人跟进时认领，或从别人手里接管。 */
	owner: "kept" | "claimed" | "taken";
	/** 从别人的保护期内接管，须先确认：已照样登记并接管，不确认就由调用方回滚。 */
	needsConfirm?: string;
};

/**
 * 登记一次联系，须在调用方的事务里执行。保护期按登记前状态判断，所以先读 person_card 再写入。
 */
export async function recordTouchIn(
	c: PoolClient,
	user: string,
	personId: string,
	input: Touch,
	takeover?: TouchTakeover,
): Promise<TouchRecorded> {
	assertModuleEnabled("pool");
	const t = touchSchema.parse(input);
	const actor = await lockPoolOperator(c, user);
	await lockFollowing(c, [personId]);
	const {
		rows: [subject],
	} = await asReader(c, user, () =>
		c.query<TouchSubject>(
			`select p.person_id as "personId",p.name,${PERSON_ROLE},p.owner_id as "ownerId",p.owner_name as "ownerName",
				p.owner_protected as "ownerProtected",p.touch_intent as "touchIntent",p.next_follow_up_at::text as "nextFollowUpAt",
				p.person_id in (${CONTACTABLE_PEOPLE}) as contactable
			 from person_card p where p.person_id=$1`,
			[personId],
		),
	);
	if (!subject) throw new NotContactable("找不到这位人员");
	if (!subject.contactable)
		throw new NotContactable(
			subject.talentType === "在职员工"
				? "在职员工不登记联系"
				: "这位人员不能登记联系",
		);
	const takingOver =
		takeover !== undefined &&
		subject.ownerId !== null &&
		subject.ownerId !== user;
	const owner =
		subject.ownerId === null ? "claimed" : takingOver ? "taken" : "kept";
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
	return {
		subject,
		owner,
		needsConfirm:
			takingOver &&
			takeoverNeedsConfirm(subject, { id: user, admin: actor.admin })
				? protectedOwnerWarning(subject.ownerName)
				: undefined,
	};
}

/** 导入资料时顺带登记的联系：人不可登记时返回 false，由导入流程决定怎么报。 */
export async function appendTouch(
	c: PoolClient,
	user: string,
	personId: string,
	input: Touch,
) {
	try {
		await recordTouchIn(c, user, personId, input);
		return true;
	} catch (error) {
		if (error instanceof NotContactable) return false;
		throw error;
	}
}

/** 独立事务里登记一次联系；不经执行器、不记审计，只供脚本与测试直接准备数据。 */
export async function addTouch(
	user: string,
	personId: string,
	touch: Touch,
	takeover?: TouchTakeover,
	confirmed = false,
) {
	return withTransaction(async (c) => {
		const done = await recordTouchIn(c, user, personId, touch, takeover);
		if (done.needsConfirm && !confirmed)
			throw new DomainError(done.needsConfirm);
	});
}

export type TouchChanged = {
	personId: string;
	before: Touch;
	/** 修改后的内容与原来一样时不写库。 */
	changed: boolean;
};

/** 修改（input 为空则删除）本人可改的一条联系记录，须在调用方的事务里执行。 */
export async function changeTouchIn(
	c: PoolClient,
	user: string,
	id: number,
	input: Touch | null,
): Promise<TouchChanged> {
	assertModuleEnabled("pool");
	await lockPoolOperator(c, user);
	const found = await asReader(c, user, () => editableTouch(c, id));
	if (!found) throw new DomainError("找不到可修改的联系记录");
	const { personId, touch } = found;
	const before = touchSchema.parse(touch);
	if (!input) {
		await c.query("delete from person_touch where id=$1", [id]);
		return { personId, before, changed: true };
	}
	const t = touchSchema.parse(input);
	const changed =
		t.touched !== before.touched ||
		(t.intent ?? null) !== (before.intent ?? null) ||
		(t.nextFollowUp ?? null) !== (before.nextFollowUp ?? null) ||
		t.notes !== before.notes;
	if (changed)
		await c.query(
			"update person_touch set touched_at=$2,intent=$3,next_follow_up_at=$4,notes=$5 where id=$1",
			[id, t.touched, t.intent, t.nextFollowUp, t.notes],
		);
	return { personId, before, changed };
}

/** 独立事务里改一条联系记录；不经执行器、不记审计，只供脚本与测试直接准备数据。 */
export async function changeTouch(
	user: string,
	id: number,
	input: Touch | null,
) {
	return withTransaction(
		async (c) => (await changeTouchIn(c, user, id, input)).personId,
	);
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

export async function touchesFor(store: DbExecutor, personId: string) {
	const { rows } = await store.execute<TouchEntry>(sql`
		select t.id, coalesce(a.name, '历史记录（作者未登记）') as author,
			t.recorded_day::text as created,
			coalesce(${sql.raw(CAN_EDIT)},false) as "canEdit",
			jsonb_build_object('touched',t.touched_at,'intent',t.intent,
				'nextFollowUp',t.next_follow_up_at,'notes',t.notes) as touch
		from person_touch t ${sql.raw(ACTIVE_VIEWER_JOIN)} left join auth_user a on a.id=t.author_id
		where t.person_id=${personId} order by ${sql.raw(TOUCH_ORDER)}`);
	return rows;
}
