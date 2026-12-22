import "@tanstack/react-start/server-only";
import type { Queryable } from "./transaction";

/**
 * 跨表的写事务靠这几把事务级建议锁排队，提交或回滚时自动释放；键里带 schema，同一个库里的几套互不相干。
 *
 * 全局锁序：① 同步 → ② 认人 → ③ 词表 → ④ 说法（共享或排他）→ 业务行。
 * 一个事务只取自己用得到的几把，但必须按这个次序取，而且在改动会与别人争抢的行之前取完。
 * 说法行只在业务行都改完之后按固定顺序一次插完（linkPhrases），排他的那把只由单独的清理事务取，
 * 于是谁都不会拿着后面的锁回头等前面的，等待关系成不了环。
 */
function key(name: string) {
	return `hashtextextended('talent_${name}:' || current_schema(), 0)`;
}

async function exclusive(client: Queryable, name: string) {
	await client.query(`select pg_advisory_xact_lock(${key(name)})`);
}

/** ① 两次同步之间排队。 */
export const syncLock = (client: Queryable) => exclusive(client, "sync");

/**
 * ② 认人、建人、给人挂资料、删资料与清理无资料人员的事务之间排队：
 * 后到的要看得见先到的建的人和挂的资料，否则会重复建人，或把刚有了资料的人当成空的删掉。
 */
export const identityLock = (client: Queryable) =>
	exclusive(client, "identity");

/** ③ 词表是整张读出、改完再写回的，改词表的事务之间排队；不挡解析、同步与检索。 */
export const termLock = (client: Queryable) => exclusive(client, "term");

/** ④ 给经历连说法的事务取共享锁，彼此不挡；挡住的只是清理。 */
export async function phraseSharedLock(client: Queryable) {
	await client.query(`select pg_advisory_xact_lock_shared(${key("phrase")})`);
}

/**
 * ④ 清理没人指的说法取排他锁：清理看不到并发事务刚连上的边，不排他就会把说法连同新边一起删掉。
 * 取它的事务不得再做别的写入。
 */
export const phraseExclusiveLock = (client: Queryable) =>
	exclusive(client, "phrase");
