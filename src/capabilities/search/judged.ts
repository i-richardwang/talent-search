import "@tanstack/react-start/server-only";
import { sql } from "drizzle-orm";
import type { ExperienceType } from "#/kernel/experience";
import { dots } from "#/kernel/format";
import { blindText } from "#/kernel/resume";
import type { SegmentVerdict } from "#/kernel/search/verification";
import { db } from "#/platform/db";
import { type DbExecutor, withCorpusSnapshot } from "#/platform/db/snapshot";
import { criterionKey, rubricVersion, SEGMENT_CONTENT } from "./verdict";

type SegmentRow = {
	name: string;
	emp_id: string | null;
	person_id: string;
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
function segmentText(
	row: SegmentRow,
	redact: (text: string) => string,
): string {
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
	const header = redact(lines.join("\n")).replaceAll("简历原文：", "简历原文:");
	const description = redact(row.description.trim());
	return description ? `${header}\n简历原文：${description}` : header;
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
	const out = new Map<
		number,
		{ content: string; text: string; redact: (text: string) => string }
	>();
	if (ids.length === 0) return out;
	const { rows } = await store.execute<SegmentRow>(sql`
		select p.name, p.emp_id, e.person_id, e.id, ${SEGMENT_CONTENT} as content, e.kind, e.experience_type, e.company, e.department,
			e.department_path, e.title, e.seq_l1, e.seq_l2, e.seq_l3, e.description,
			coalesce((
				select json_agg(json_build_object(
					'text', ph.text, 'engagement', ep.engagement) order by ph.text)
				from experience_phrase ep join phrase ph on ph.id = ep.phrase_id
				where ep.experience_id = e.id and ep.route = 'skill'), '[]') as skills
		from experience e join person_card p on p.person_id = e.person_id
		where e.id = any(${sql.param([...ids])}::int[])`);
	for (const row of rows) {
		const withheld = [row.name, row.emp_id ?? "", row.person_id].filter(
			(value) => value.length >= 2,
		);
		const redact = (text: string) => blindText(text, withheld);
		out.set(row.id, {
			content: row.content,
			text: segmentText(row, redact),
			redact,
		});
	}
	return out;
}

type Entry = SegmentVerdict & { criterion: string; content: string };
type Cached = SegmentVerdict & { criterion_key: string; content: string };
const cacheColumns = sql`criterion_key, content, verdict, match_score as score, quote, reason`;

export async function saveVerdicts(
	verdicts: readonly Entry[],
	version = rubricVersion(),
) {
	if (!verdicts.length) return [];
	const keys = verdicts.map((v) => criterionKey(v.criterion));
	const entries = [
		...new Map(
			verdicts.map((v, i) => [keys[i] + v.content, { ...v, key: keys[i] }]),
		).values(),
	];
	const criteria = sql.param(entries.map((v) => v.key));
	const contents = sql.param(entries.map((v) => v.content));
	const { rows } = await db.execute<Cached>(sql`
		insert into experience_verdict as old
			(rubric_version, criterion_key, content, verdict, match_score, quote, reason)
		select ${version}, * from unnest(
			${criteria}::text[],
			${contents}::text[],
			${sql.param(entries.map((v) => v.verdict))}::text[],
			${sql.param(entries.map((v) => v.score))}::int[],
			${sql.param(entries.map((v) => v.quote))}::text[],
			${sql.param(entries.map((v) => v.reason))}::text[]
		) as v(criterion_key, content, verdict, match_score, quote, reason)
		order by criterion_key, content
		on conflict (rubric_version, criterion_key, content) do update set
			match_score = coalesce(old.match_score, excluded.match_score),
			quote = coalesce(old.quote, excluded.quote),
			updated_at = now()
		where old.verdict = excluded.verdict and (
			(old.match_score is null and excluded.match_score is not null)
			or (old.quote is null and excluded.quote is not null)
		)
		returning ${cacheColumns}`);
	// 并发首写可能已被另一实例抢先提交，冲突时回读胜出的结论，保证流与刷新后的名单一致。
	const saved =
		rows.length === entries.length
			? rows
			: (
					await db.execute<Cached>(sql`
		select ${cacheColumns} from experience_verdict
		where rubric_version = ${version}
			and (criterion_key, content) in (select * from unnest(${criteria}::text[], ${contents}::text[]))`)
				).rows;
	const byKey = new Map(
		saved.map(({ criterion_key, content, ...result }) => [
			criterion_key + content,
			result,
		]),
	);
	return verdicts.map((v, i) => {
		const result = byKey.get(keys[i] + v.content);
		if (!result) throw new Error("经历核验结果未保存");
		return result;
	});
}
