import "@tanstack/react-start/server-only";
import { phraseExclusiveLock } from "#/platform/db/locks";
import { type Queryable, withTransaction } from "#/platform/db/transaction";
import type { Phrasing } from "./route-texts";

/** 一段经历与它的一条说法。 */
export type PhraseLink = Phrasing & { experienceId: number };

/**
 * 给经历连上说法。须已取 phraseSharedLock；一个事务里只调用一次，放在经历行都改完之后：
 * 说法按固定顺序一次插完，两个事务各自插入同一批新说法时才不会互等成死锁。
 * 同一事务里后来又被删掉的经历不再连。
 */
export async function linkPhrases(
	client: Queryable,
	links: readonly PhraseLink[],
): Promise<void> {
	if (!links.length) return;
	await client.query(
		`insert into phrase (text) select t from unnest($1::text[]) as t order by t
		 on conflict (text_key) do nothing`,
		[[...new Set(links.map((link) => link.text))]],
	);
	await client.query(
		`insert into experience_phrase (experience_id, route, phrase_id, engagement)
		 select l.experience_id, l.route, p.id, l.engagement
		 from unnest($1::int[], $2::text[], $3::text[], $4::text[]) as l(experience_id, route, text, engagement)
		 join experience e on e.id=l.experience_id
		 join phrase p on p.text_key=md5(l.text)
		 on conflict do nothing`,
		[
			links.map((link) => link.experienceId),
			links.map((link) => link.route),
			links.map((link) => link.text),
			links.map((link) => link.engagement),
		],
	);
}

/**
 * 清掉没有经历指着的说法。在业务事务提交之后单独跑：它要排他，放进业务事务会挡住所有连说法的写入。
 * 没清成只是多留几行，不影响检索结果，记下来等下一次。
 */
export async function pruneOrphanPhrases(): Promise<void> {
	try {
		await withTransaction(async (client) => {
			await phraseExclusiveLock(client);
			await client.query(
				`delete from phrase p
				 where not exists (
					select 1 from experience_phrase ep where ep.phrase_id = p.id)`,
			);
		});
	} catch (error) {
		console.error("没有清理无人使用的说法", error);
	}
}
