import "@tanstack/react-start/server-only";
import { sql } from "drizzle-orm";
import type { ExperienceType } from "#/kernel/experience";
import { dots } from "#/kernel/format";
import { type DbExecutor, withCorpusSnapshot } from "#/platform/db/snapshot";
import { criterionKey, SEGMENT_CONTENT } from "./verdict";

type SegmentRow = {
	id: number;
	content: string;
	kind: "internal" | "external";
	experience_type: ExperienceType;
	company: string;
	department_path: string;
	department: string;
	title: string;
	seq_l1: string;
	seq_l2: string;
	seq_l3: string;
	description: string;
	skills: { text: string; engagement: string | null }[];
};

/** 故意不含起止时间（时效与时长由排序层处理）且不截断原文，避免模型因信息缺失持久化误判结论。 */
function segmentText(row: SegmentRow): string {
	const lines: string[] = [];
	if (row.kind === "internal")
		lines.push(
			`公司内的任职，部门：${row.department_path || row.department || "未登记"}`,
		);
	else if (row.experience_type === "project")
		lines.push(
			row.company ? `独立项目经历，机构：${row.company}` : "独立项目经历",
		);
	else {
		const kind =
			row.experience_type === "internship" ? "外部实习经历" : "外部的经历";
		lines.push(`${kind}，公司：${row.company || "未登记"}`);
	}
	const seq = dots(row.seq_l1, row.seq_l2, row.seq_l3);
	if (seq) lines.push(`序列：${seq}`);
	lines.push(`岗位：${row.title || "未登记"}`);
	if (row.skills.length > 0)
		lines.push(
			`技能：${row.skills
				.map((s) => [s.engagement, s.text].filter(Boolean).join(" "))
				.join("、")}`,
		);
	const description = row.description.trim();
	if (description) lines.push(`简历原文：${description}`);
	return lines.join("\n");
}

export async function segmentTexts(
	rootTurnId: string,
	ids: readonly number[],
): Promise<Map<number, { content: string; text: string }>> {
	if (ids.length === 0) return new Map();
	return withCorpusSnapshot({ chain: rootTurnId }, (store) =>
		readSegmentTexts(store, ids),
	);
}

export async function readSegmentTexts(
	store: DbExecutor,
	ids: readonly number[],
) {
	const out = new Map<number, { content: string; text: string }>();
	if (ids.length === 0) return out;
	const { rows } = await store.execute<SegmentRow>(sql`
		select e.id, ${SEGMENT_CONTENT} as content, e.kind, e.experience_type, e.company, e.department,
			e.department_path, e.title, e.seq_l1, e.seq_l2, e.seq_l3, e.description,
			coalesce((
				select json_agg(json_build_object(
					'text', ph.text, 'engagement', ep.engagement) order by ph.text)
				from experience_phrase ep join phrase ph on ph.id = ep.phrase_id
				where ep.experience_id = e.id and ep.route = 'skill'), '[]') as skills
		from experience e
		where e.id = any(${sql.param([...ids])}::int[])`);
	for (const row of rows)
		out.set(row.id, { content: row.content, text: segmentText(row) });
	return out;
}

type Verdict = { criterion: string; content: string; fits: boolean };

export async function saveVerdicts(
	rootTurnId: string,
	verdicts: readonly Verdict[],
	store: Pick<DbExecutor, "execute">,
): Promise<void> {
	if (verdicts.length === 0) return;
	await store.execute(sql`
		insert into experience_verdict (root_turn_id, criterion_key, content, fits)
		select ${rootTurnId}, * from unnest(
			${sql.param(verdicts.map((v) => criterionKey(v.criterion)))}::text[],
			${sql.param(verdicts.map((v) => v.content))}::text[],
			${sql.param(verdicts.map((v) => v.fits))}::boolean[])
		on conflict do nothing`);
}

type ScoreUpdate = {
	criterion: string;
	content: string;
	textKey: string;
	score: number;
};

export async function savedScores<
	T extends Pick<ScoreUpdate, "criterion" | "textKey">,
>(store: DbExecutor, rootTurnId: string, input: readonly T[]) {
	const cached = new Map<T, number>();
	if (!input.length) return cached;
	const { rows } = await store.execute<{ position: number; score: number }>(sql`
		select w.ord::int as position, prior.match_score as score
		from unnest(
			${sql.param(input.map((e) => criterionKey(e.criterion)))}::text[],
			${sql.param(input.map((e) => e.textKey))}::text[]
		) with ordinality w(criterion_key, text_key, ord)
		cross join lateral (
			select v.match_score from experience_verdict v
			where v.root_turn_id = ${rootTurnId} and v.criterion_key = w.criterion_key
				and v.score_text_key = w.text_key limit 1
		) prior`);
	for (const { position, score } of rows) {
		const entry = input[position - 1];
		if (entry) cached.set(entry, score);
	}
	return cached;
}

export async function saveScores(
	rootTurnId: string,
	scores: readonly ScoreUpdate[],
	store: Pick<DbExecutor, "execute">,
) {
	if (!scores.length) return;
	await store.execute(sql`
		update experience_verdict v set match_score = s.score, score_text_key = s.text_key
		from unnest(
			${sql.param(scores.map((s) => criterionKey(s.criterion)))}::text[],
			${sql.param(scores.map((s) => s.content))}::text[],
			${sql.param(scores.map((s) => s.textKey))}::text[],
			${sql.param(scores.map((s) => s.score))}::int[]
		) s(criterion_key, content, text_key, score)
		where v.root_turn_id = ${rootTurnId} and v.criterion_key = s.criterion_key and v.content = s.content
			and v.fits and v.match_score is null`);
}
