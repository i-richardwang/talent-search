import "@tanstack/react-start/server-only";
import { BLIND_MIN_PEOPLE } from "#/kernel/trust-zones";
import { saveConclusions } from "#/platform/db/conclusion";
import { type Queryable, withTransaction } from "#/platform/db/transaction";
import type { Report } from "./report";
import { conform } from "./vocabulary-rules";

export function modelJudge(model: string): string {
	return `model:${model}`;
}

export function agentJudge(name: unknown): string | null {
	if (typeof name !== "string") return null;
	const trimmed = name.trim();
	return /^[A-Za-z0-9._-]{1,40}$/.test(trimmed) ? `agent:${trimmed}` : null;
}

export type Member = { word: string; people: number };

/** writers 是亲手写这个词的人数；为 0 的词是判定方起的上位名字。 */
export type Question = Member & { writers: number; near: Member[] };

type Pending = Question & {
	id: number;
	fnVersion: string;
	inputKey: string;
	collectedAt: Date;
};

type Judged = Pending & { judge: string; judgment: unknown };

type Row = {
	id: number;
	fn_version: string;
	input_key: string;
	word: string;
	people: number;
	writers: number;
	near: Member[];
	collected_at: Date;
};

const COLUMNS =
	"r.id, r.fn_version, r.input_key, r.word, r.people, r.writers, r.near, r.collected_at";

/** 队列行与它的判定按函数版本和问题的输入键对上；判定存在结论表里。 */
const ANSWERED = `c.kind = 'review' and c.fn_version = r.fn_version and c.input_key = r.input_key`;
const ANSWER = `conclusion c on ${ANSWERED}`;

/**
 * 当前可以交进 blind 的词表口径：至少 BLIND_MIN_PEOPLE 人亲手写过、由判定方凭空起出（term.coined），
 * 或从已脱敏原文里抽出的技能。收词、领题与清理陈旧队列共用这一份。
 */
export const SHAREABLE = `u.writers >= ${BLIND_MIN_PEOPLE}
	or coalesce(t.coined, false)
	or exists (
		select from phrase p join experience_phrase ep on ep.phrase_id = p.id and ep.route = 'skill'
		where p.text_key = md5(u.word))`;

const SHAREABLE_WORDS = `shareable as (
	select u.word
	from term_in_use u
	left join term t on t.word = u.word
	where ${SHAREABLE}
)`;

const ROW_SHAREABLE = `exists (select from shareable s where s.word = r.word)
	and not exists (
		select from jsonb_array_elements(r.near) n
		where not exists (select from shareable s where s.word = n ->> 'word')
	)`;

function pending(row: Row): Pending {
	return {
		collectedAt: row.collected_at,
		fnVersion: row.fn_version,
		id: row.id,
		inputKey: row.input_key,
		near: row.near,
		people: row.people,
		word: row.word,
		writers: row.writers,
	};
}

/** 还没有判定且词与参考词当下仍满足分享资格的词，按编号从 after 之后取。 */
export async function openWords(
	client: Queryable,
	fnVersion: string,
	limit?: number,
	after = 0,
): Promise<Pending[]> {
	const { rows } = await client.query<Row>(
		`with ${SHAREABLE_WORDS}
		 select ${COLUMNS}
		 from review_word r
		 where r.fn_version = $1 and r.id > $2
		   and not exists (select from conclusion c where ${ANSWERED})
		   and ${ROW_SHAREABLE}
		 order by r.id limit $3`,
		[fnVersion, after, limit ?? null],
	);
	return rows.map(pending);
}

/** 某条队列行当下是否仍存在、未作答且词与全部参考词仍满足分享资格。 */
export async function isWordOpen(
	client: Queryable,
	id: number,
	fnVersion: string,
): Promise<boolean> {
	const { rows } = await client.query<{ ok: boolean }>(
		`with ${SHAREABLE_WORDS}
		 select exists (
		   select from review_word r
		   where r.id = $1 and r.fn_version = $2
		     and not exists (select from conclusion c where ${ANSWERED})
		     and ${ROW_SHAREABLE}
		 ) as ok`,
		[id, fnVersion],
	);
	return rows[0]?.ok === true;
}

export async function busyWords(
	client: Queryable,
	fnVersion: string,
): Promise<Set<string>> {
	const { rows } = await client.query<{ word: string }>(
		"select word from review_word where fn_version = $1",
		[fnVersion],
	);
	return new Set(rows.map((row) => row.word));
}

export async function collect(
	client: Queryable,
	fnVersion: string,
	questions: Question[],
): Promise<void> {
	if (questions.length === 0) return;
	await client.query(
		`insert into review_word (fn_version, word, people, writers, near)
		 select $1, * from unnest($2::text[], $3::int[], $4::int[], $5::jsonb[])
		 on conflict (word) do nothing`,
		[
			fnVersion,
			questions.map((one) => one.word),
			questions.map((one) => one.people),
			questions.map((one) => one.writers),
			questions.map((one) => JSON.stringify(one.near)),
		],
	);
}

export function conformTo(
	question: Pick<Question, "word" | "writers" | "near">,
	judgment: unknown,
) {
	return conform(
		judgment,
		question.word,
		question.near.map((one) => one.word),
		question.writers > 0,
	);
}

export type Submission = "accepted" | "invalid" | "missing" | "taken";

/**
 * 判定在独立短事务内按行锁住 review_word，核对分享资格与领域规则后再写结论：
 * 退回重判的 forget() 须删同一行 review_word，靠行锁序列化，避免迟到提交写进重收后的同名新题。
 */
export async function submitPlacement(
	id: number,
	fnVersion: string,
	judge: string,
	judgment: unknown,
): Promise<Submission> {
	return withTransaction((client) =>
		submitPlacementIn(client, id, fnVersion, judge, judgment),
	);
}

/** 须在事务内调用：持有 review_word 行锁直至提交，供 submitPlacement 与并发测试复用。 */
export async function submitPlacementIn(
	client: Queryable,
	id: number,
	fnVersion: string,
	judge: string,
	judgment: unknown,
): Promise<Submission> {
	const { rows } = await client.query<
		Pick<Row, "word" | "near" | "writers" | "input_key"> & {
			taken: boolean;
			shareable: boolean;
		}
	>(
		`with ${SHAREABLE_WORDS}
		 select r.word, r.near, r.writers, r.input_key,
		   exists (select from conclusion c where ${ANSWERED}) as taken,
		   (${ROW_SHAREABLE}) as shareable
		 from review_word r
		 where r.id = $1 and r.fn_version = $2
		 for update of r`,
		[id, fnVersion],
	);
	const row = rows[0];
	if (!row?.shareable) return "missing";
	if (row.taken) return "taken";
	if (!conformTo(row, judgment)) return "invalid";
	const saved = await saveConclusions(
		client,
		"review",
		fnVersion,
		[{ inputKey: row.input_key, output: { word: row.word, judgment } }],
		judge,
	);
	return saved.size ? "accepted" : "taken";
}

/** 判定标准换版后旧队列作废；未作答但词或参考词已不再满足分享门槛的陈旧问题一并移出，由收词重算。 */
export async function discardStale(
	client: Queryable,
	report: Report,
	fnVersion: string,
): Promise<void> {
	const { rowCount: outdated } = await client.query(
		"delete from review_word where fn_version <> $1",
		[fnVersion],
	);
	if (outdated)
		report(`  ${outdated} 个词的判定标准已更新，已作废并按新标准重收`);
	const { rowCount: unshareable } = await client.query(
		`with ${SHAREABLE_WORDS}
		 delete from review_word r
		 where r.fn_version = $1
		   and not exists (select from conclusion c where ${ANSWERED})
		   and not (${ROW_SHAREABLE})`,
		[fnVersion],
	);
	if (unshareable)
		report(`  ${unshareable} 个待判词或参考词不再满足分享门槛，已移出队列`);
}

/** 已有判定、还没生效的词，按编号取一批并锁住队列行。 */
export async function judged(
	client: Queryable,
	fnVersion: string,
	limit?: number,
): Promise<Judged[]> {
	const { rows } = await client.query<
		Row & { judge: string | null; output: { judgment: unknown } }
	>(
		`select ${COLUMNS}, c.model as judge, c.output
		 from review_word r join ${ANSWER}
		 where r.fn_version = $1 and not c.failed
		 order by r.id limit $2 for update of r skip locked`,
		[fnVersion, limit ?? null],
	);
	return rows.map((row) => ({
		...pending(row),
		judge: row.judge ?? "",
		judgment: row.output.judgment,
	}));
}

/** 须与写入 term 表同事务执行，避免下一轮重复应用同一判定。 */
export async function remove(client: Queryable, ids: number[]): Promise<void> {
	if (ids.length === 0) return;
	await client.query("delete from review_word where id = any($1::int[])", [
		ids,
	]);
}

/** 生效时才发现不成立的判定（归属成环、指向了不是能力的词）连结论一起作废，这个词下一轮重新问。 */
export async function retract(
	client: Queryable,
	fnVersion: string,
	inputKeys: readonly string[],
): Promise<void> {
	if (inputKeys.length === 0) return;
	await client.query(
		"delete from conclusion where kind = 'review' and fn_version = $1 and input_key = any($2::text[])",
		[fnVersion, inputKeys],
	);
}

/** 退回重判的词：队列里的问题和它们已有的判定一起作废，下一次收词按新问题重新问。 */
export async function forget(
	client: Queryable,
	words: readonly string[],
): Promise<void> {
	if (words.length === 0) return;
	await client.query("delete from review_word where word = any($1::text[])", [
		words,
	]);
	await client.query(
		"delete from conclusion where kind = 'review' and output ->> 'word' = any($1::text[])",
		[words],
	);
}

export function byJudge(rows: Judged[]): string {
	const counts = new Map<string, number>();
	for (const row of rows)
		counts.set(row.judge, (counts.get(row.judge) ?? 0) + 1);
	return [...counts].map(([judge, count]) => `${judge} ${count} 个`).join("、");
}
