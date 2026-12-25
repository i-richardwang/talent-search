import "@tanstack/react-start/server-only";
import { sql } from "drizzle-orm";
import { type ExperienceType, registeredTexts } from "#/kernel/experience";
import type { SegmentVerdict } from "#/kernel/search/verification";
import { profileModel } from "#/platform/ai/router";
import { db } from "#/platform/db";
import { blindRedactors, type Redact } from "#/platform/db/blind-redactors";
import type { DbExecutor } from "#/platform/db/snapshot";
import { SearchTerms } from "./terms";
import { rubricVersion, SEGMENT_CONTENT, verdictKey } from "./verdict";

/** 经历原文，可能写着本人的姓名与联系方式；只能交给 segmentTexts 遮过再用。 */
type SegmentRow = {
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

/**
 * 只写得到登记文字、技能与简历原文：核验读到的每个字都搜得到。
 * 故意不含起止时间（时效与时长由排序层处理）且不截断原文，避免模型因信息缺失持久化误判结论。
 */
function segmentText(row: SegmentRow, redact: Redact): string {
	const lines: string[] = [];
	const { department, company, sequence, title } = registeredTexts({
		kind: row.kind,
		company: row.company,
		department: row.department,
		departmentPath: row.department_path,
		title: row.title,
		seqL1: row.seq_l1,
		seqL2: row.seq_l2,
		seqL3: row.seq_l3,
	});
	if (row.kind === "internal")
		lines.push(`公司内的任职，部门：${department || "未登记"}`);
	else if (row.experience_type === "project")
		lines.push(company ? `独立项目经历，机构：${company}` : "独立项目经历");
	else {
		const kind =
			row.experience_type === "internship" ? "外部实习经历" : "外部的经历";
		lines.push(`${kind}，公司：${company || "未登记"}`);
	}
	if (sequence) lines.push(`序列：${sequence}`);
	lines.push(`岗位：${title || "未登记"}`);
	if (row.skills.length > 0)
		lines.push(
			`技能：${row.skills
				.map((s) => [s.engagement, s.text].filter(Boolean).join(" "))
				.join("、")}`,
		);
	const header = redact(lines.join("\n")).replaceAll("简历原文：", "简历原文:");
	const original = redact(row.description.trim());
	return original ? `${header}\n简历原文：${original}` : header;
}

/** 在调用方的快照里取经历原文，只取得到这份快照看得见的段。 */
export async function readSegments(
	store: DbExecutor,
	ids: readonly number[],
): Promise<SegmentRow[]> {
	if (ids.length === 0) return [];
	const { rows } = await store.execute<SegmentRow>(sql`
		select e.person_id, e.id, ${SEGMENT_CONTENT} as content, e.kind, e.experience_type, e.company, e.department,
			e.department_path, e.title, e.seq_l1, e.seq_l2, e.seq_l3, e.description,
			coalesce((
				select json_agg(json_build_object(
					'text', ph.text, 'engagement', ep.engagement) order by ph.text)
				from experience_phrase ep join phrase ph on ph.id = ep.phrase_id
				where ep.experience_id = e.id and ep.route = 'skill'), '[]') as skills
		from experience e where e.id = any(${sql.param([...ids])}::int[])`);
	return rows;
}

/** 遮好的一段经历，连同本人的遮蔽函数：同一次请求里的共用文字还要用它再遮一遍。 */
export type SegmentText = {
	personId: string;
	content: string;
	text: string;
	hasDescription: boolean;
	redact: Redact;
};

/** 遮掉本人身份后可以交给模型的经历文字；快照结束之后调用。 */
export async function segmentTexts(
	segments: readonly SegmentRow[],
	privateTerms?: readonly string[] | null,
): Promise<Map<number, SegmentText>> {
	const redactors = await blindRedactors(segments.map((row) => row.person_id));
	if (privateTerms?.length) {
		const terms = new SearchTerms(privateTerms);
		for (const [id, redact] of redactors)
			redactors.set(id, (text) => terms.redact(redact(text)));
	}
	return new Map(
		segments.flatMap((row) => {
			const redact = redactors.get(row.person_id);
			if (!redact) return [];
			const segment: SegmentText = {
				personId: row.person_id,
				content: row.content,
				text: segmentText(row, redact),
				hasDescription: row.description.trim().length > 0,
				redact,
			};
			return [[row.id, segment] as const];
		}),
	);
}

type Entry = SegmentVerdict & { criterion: string; content: string };
type Saved = { input_key: string; output: SegmentVerdict };

/** 同一内容只补同判定下缺失的分数与摘录，冲突时沿用先写入的结论。 */
export async function saveVerdicts(
	verdicts: readonly Entry[],
	version = rubricVersion(),
	{ redactShared }: { redactShared?: Redact } = {},
): Promise<SegmentVerdict[]> {
	if (!verdicts.length) return [];
	const byKey = new Map<string, SegmentVerdict>();
	const keys = verdicts.map(
		({ criterion, content, verdict, score, quote, reason }) => {
			const key = verdictKey(criterion, content);
			if (!byKey.has(key)) byKey.set(key, { quote, reason, score, verdict });
			return key;
		},
	);
	const entries = [...byKey].map(([key, output]) => ({ key, output }));
	const kept = (field: "score" | "quote") =>
		sql.raw(
			`coalesce(nullif(old.output -> '${field}', 'null'::jsonb), excluded.output -> '${field}')`,
		);
	const missing = (field: "score" | "quote") =>
		sql.raw(
			`(old.output ->> '${field}' is null and excluded.output ->> '${field}' is not null)`,
		);
	const supplemented = sql`old.output || jsonb_build_object('score', ${kept("score")}, 'quote', ${kept("quote")})`;
	const canSupplement = sql`old.output ->> 'verdict' = excluded.output ->> 'verdict'
		and (${missing("score")} or ${missing("quote")})`;
	return db.transaction(async (tx) => {
		const { rows } = await tx.execute<Saved>(sql`
			insert into conclusion as old (kind, fn_version, input_key, output, model)
			select 'assess', ${version}, v.key, v.output, ${profileModel("assess")}
			from jsonb_to_recordset(${JSON.stringify(entries)}::jsonb) as v(key text, output jsonb)
			order by v.key
			on conflict (kind, fn_version, input_key) do update set output = ${supplemented}, updated_at = now() where ${canSupplement}
			returning input_key, output`);
		// ON CONFLICT 也锁住未通过 WHERE 的行。持锁回读首写结果，脱敏修正与首写结论保持一致。
		const saved = new Map(
			rows.map(({ input_key, output }) => [input_key, output]),
		);
		const conflicts = [...byKey.keys()].filter((key) => !saved.has(key));
		if (conflicts.length) {
			const { rows } = await tx.execute<Saved>(sql`
				select input_key, output from conclusion
				where kind = 'assess' and fn_version = ${version}
					and input_key = any(${sql.param(conflicts)}::text[])`);
			for (const row of rows) saved.set(row.input_key, row.output);
		}
		if (redactShared) {
			const fixes = entries.flatMap(({ key, output }) => {
				const current = saved.get(key);
				if (!current?.reason || redactShared(current.reason) === current.reason)
					return [];
				// 不把支持相反判定的理由附到首写结论上。
				const reason =
					current.verdict === output.verdict &&
					output.reason &&
					redactShared(output.reason) === output.reason
						? output.reason
						: null;
				return [{ key, reason }];
			});
			if (fixes.length) {
				const { rows } = await tx.execute<Saved>(sql`
					update conclusion c set output = c.output || jsonb_build_object('reason', v.reason), updated_at = now()
					from jsonb_to_recordset(${JSON.stringify(fixes)}::jsonb) as v(key text, reason text)
					where c.kind = 'assess' and c.fn_version = ${version} and c.input_key = v.key
					returning c.input_key, c.output`);
				for (const row of rows) saved.set(row.input_key, row.output);
			}
		}
		return keys.map((key) => {
			const result = saved.get(key);
			if (!result) throw new Error("经历核验结果未保存");
			return result;
		});
	});
}
