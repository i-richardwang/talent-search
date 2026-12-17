import "@tanstack/react-start/server-only";
import type { CorpusClient } from "#/platform/db/corpus-session";
import type { Report } from "./report";
import { conform } from "./vocabulary-rules";

export type Judge = "model" | "external" | "off";

export function modelJudge(model: string): string {
	return `model:${model}`;
}

export function agentJudge(name: unknown): string | null {
	if (typeof name !== "string") return null;
	const trimmed = name.trim();
	return /^[A-Za-z0-9._-]{1,40}$/.test(trimmed) ? `agent:${trimmed}` : null;
}

export type Member = { word: string; people: number };

export type Question = Member & { near: Member[] };

type Pending = Question & {
	id: number;
	guideIdentity: string;
	collectedAt: Date;
};

type Judged = Pending & { judge: string; judgment: unknown };

type Row = {
	id: number;
	guide_identity: string;
	word: string;
	people: number;
	near: Member[];
	collected_at: Date;
	judge: string | null;
	judgment: unknown;
};

const COLUMNS =
	"id, guide_identity, word, people, near, collected_at, judge, judgment";

function pending(row: Row): Pending {
	return {
		collectedAt: row.collected_at,
		guideIdentity: row.guide_identity,
		id: row.id,
		near: row.near,
		people: row.people,
		word: row.word,
	};
}

export async function openWords(
	client: CorpusClient,
	guideIdentity: string,
	limit?: number,
	skipped: number[] = [],
): Promise<Pending[]> {
	const { rows } = await client.query<Row>(
		`select ${COLUMNS}
		 from review_word
		 where guide_identity = $1 and judge is null and not (id=any($2::int[]))
		 order by collected_at, id limit $3`,
		[guideIdentity, skipped, limit ?? null],
	);
	return rows.map(pending);
}

export async function busyWords(
	client: CorpusClient,
	guideIdentity: string,
): Promise<Set<string>> {
	const { rows } = await client.query<{ word: string }>(
		"select word from review_word where guide_identity = $1",
		[guideIdentity],
	);
	return new Set(rows.map((row) => row.word));
}

export async function collect(
	client: CorpusClient,
	guideIdentity: string,
	questions: Question[],
): Promise<void> {
	if (questions.length === 0) return;
	await client.query(
		`insert into review_word (guide_identity, word, people, near)
		 select $1, * from unnest($2::text[], $3::int[], $4::jsonb[])`,
		[
			guideIdentity,
			questions.map((one) => one.word),
			questions.map((one) => one.people),
			questions.map((one) => JSON.stringify(one.near)),
		],
	);
}

export type Submission = "accepted" | "missing" | "taken";

/** 不持语料写者锁，仅 CAS 更新队列行；已被抢占返回 taken。 */
export async function submitJudgment(
	client: CorpusClient,
	id: number,
	guideIdentity: string,
	judge: string,
	judgment: unknown,
): Promise<Submission> {
	const { rowCount } = await client.query(
		`update review_word set judge = $3, judgment = $4
		 where id = $1 and guide_identity = $2 and judge is null`,
		[id, guideIdentity, judge, JSON.stringify(judgment)],
	);
	if (rowCount) return "accepted";
	const { rows } = await client.query<{ judge: string | null }>(
		"select judge from review_word where id = $1 and guide_identity = $2",
		[id, guideIdentity],
	);
	return rows[0]?.judge ? "taken" : "missing";
}

export async function submitPlacement(
	client: CorpusClient,
	id: number,
	identity: string,
	judge: string,
	judgment: unknown,
) {
	const { rows } = await client.query<Pick<Row, "word" | "near" | "judge">>(
		"select word,near,judge from review_word where id=$1 and guide_identity=$2",
		[id, identity],
	);
	const row = rows[0];
	if (!row) return "missing";
	if (row.judge) return "taken";
	if (
		!conform(
			judgment,
			row.word,
			row.near.map((r) => r.word),
		)
	)
		return "invalid";
	return submitJudgment(client, id, identity, judge, judgment);
}

export async function discardStale(
	client: CorpusClient,
	report: Report,
	guideIdentity: string,
): Promise<void> {
	const { rowCount } = await client.query(
		"delete from review_word where guide_identity <> $1",
		[guideIdentity],
	);
	if (rowCount)
		report(`  ${rowCount} 个词的判定标准已更新，已作废并按新标准重收`);
}

export async function judged(
	client: CorpusClient,
	guideIdentity: string,
): Promise<Judged[]> {
	const { rows } = await client.query<Row>(
		`select ${COLUMNS}
		 from review_word
		 where guide_identity = $1 and judge is not null
		 order by id`,
		[guideIdentity],
	);
	return rows.map((row) => ({
		...pending(row),
		judge: row.judge as string,
		judgment: row.judgment,
	}));
}

/** 须与写入 term 表同事务执行，避免下一轮重复应用同一判定。 */
export async function remove(
	client: CorpusClient,
	ids: number[],
): Promise<void> {
	if (ids.length === 0) return;
	await client.query("delete from review_word where id = any($1::int[])", [
		ids,
	]);
}

export function byJudge(rows: Judged[]): string {
	const counts = new Map<string, number>();
	for (const row of rows)
		counts.set(row.judge, (counts.get(row.judge) ?? 0) + 1);
	return [...counts].map(([judge, count]) => `${judge} ${count} 个`).join("、");
}
