import "@tanstack/react-start/server-only";
import type { Queryable } from "#/platform/db/transaction";

const PHRASE_LOCK = "hashtextextended('talent_phrase:' || current_schema(), 0)";

/**
 * 给经历连说法的事务先取这把共享锁。清理没人指的说法取同一把排他锁：
 * 否则清理看不到并发事务刚连上的边，会把说法连同新边一起删掉。
 */
export async function linkingPhrases(client: Queryable): Promise<void> {
	await client.query(`select pg_advisory_xact_lock_shared(${PHRASE_LOCK})`);
}

/**
 * 稍后还要清理说法的事务，连边之前就取排他锁：
 * 先共享后升级的话，两个这样的事务会互相等对方放掉共享锁。
 */
export async function reshapingPhrases(client: Queryable): Promise<void> {
	await client.query(`select pg_advisory_xact_lock(${PHRASE_LOCK})`);
}

/** 须在事务内调用：排他锁等在途的连边事务提交后，删除语句才取快照。 */
export async function prunePhrases(client: Queryable): Promise<void> {
	await reshapingPhrases(client);
	await client.query(
		`delete from phrase p
		 where not exists (
			select 1 from experience_phrase ep where ep.phrase_id = p.id)`,
	);
}
