import "@tanstack/react-start/server-only";
import { sql } from "drizzle-orm";
import { type ExperienceType, registeredTexts } from "#/kernel/experience";
import type { SegmentVerdict } from "#/kernel/search/verification";
import { profileModel } from "#/platform/ai/router";
import { db } from "#/platform/db";
import { blindRedactors, type Redact } from "#/platform/db/blind-redactors";
import type { DbExecutor } from "#/platform/db/snapshot";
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
 * 只写得到登记文字与技能：核验读到的每个字都搜得到，也都算进内容指纹。
 * 故意不含起止时间（时效与时长由排序层处理）且不截断原文，避免模型因信息缺失持久化误判结论。
 */
function segmentText(row: SegmentRow, redact: Redact): string {
	const lines: string[] = [];
	const { department, company, sequence, title, description } = registeredTexts(
		{
			kind: row.kind,
			company: row.company,
			department: row.department,
			departmentPath: row.department_path,
			title: row.title,
			seqL1: row.seq_l1,
			seqL2: row.seq_l2,
			seqL3: row.seq_l3,
			description: row.description,
		},
	);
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
	const original = redact(description.trim());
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
): Promise<Map<number, SegmentText>> {
	const redactors = await blindRedactors(segments.map((row) => row.person_id));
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

type Entry = SegmentVerdict & {
	criterion: string;
	content: string;
	/** 条件覆写：仅当库里现有结论的 reason 正好是这份不干净旧值时才替换，绝不误盖更新的重新核验。 */
	replacing?: string;
};

/**
 * 核验结论存进结论表。默认先到先得：并发首写与缓存共用同一份结论，后到的只补上缺的分数与摘录。
 * overwrite 用于用户要求的重新核验，新结论整条覆盖旧结论。
 */
export async function saveVerdicts(
	verdicts: readonly Entry[],
	version = rubricVersion(),
	{ overwrite = false }: { overwrite?: boolean } = {},
): Promise<SegmentVerdict[]> {
	if (!verdicts.length) return [];
	const deduped = new Map<
		string,
		{ output: SegmentVerdict; replacing?: string }
	>();
	const keys = verdicts.map(
		({ criterion, content, verdict, score, quote, reason, replacing }) => {
			const key = verdictKey(criterion, content);
			deduped.set(key, {
				output: { quote, reason, score, verdict },
				replacing: replacing ?? deduped.get(key)?.replacing,
			});
			return key;
		},
	);
	const entries = [...deduped].map(([key, { output }]) => ({ key, output }));
	const replacing = Object.fromEntries(
		[...deduped].flatMap(([key, item]) =>
			item.replacing !== undefined ? [[key, item.replacing]] : [],
		),
	);
	const hasCas = !overwrite && Object.keys(replacing).length > 0;
	const expected = sql`(${JSON.stringify(replacing)}::jsonb ->> excluded.input_key)`;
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
	// 条件替换失配说明结论已变，连补分与摘录也不能覆盖后到的强制重核。
	const matches = sql`old.output ->> 'reason' = ${expected}`;
	const update = overwrite
		? sql`output = excluded.output, failed = false, updated_at = now()`
		: hasCas
			? sql`output = case when ${matches} then excluded.output else ${supplemented} end,
				failed = case when ${matches} then false else old.failed end,
				updated_at = now()
			where ${matches} or (${expected} is null and ${canSupplement})`
			: sql`output = ${supplemented}, updated_at = now() where ${canSupplement}`;
	type Saved = { input_key: string; output: SegmentVerdict };
	const { rows } = await db.execute<Saved>(sql`
		insert into conclusion as old (kind, fn_version, input_key, output, model)
		select 'assess', ${version}, v.key, v.output, ${profileModel("assess")}
		from jsonb_to_recordset(${JSON.stringify(entries)}::jsonb) as v(key text, output jsonb)
		order by v.key
		on conflict (kind, fn_version, input_key) do update set ${update}
		returning input_key, output`);
	// 并发首写可能已被另一实例抢先提交，冲突时回读胜出的结论，保证流与刷新后的名单一致。
	const saved =
		rows.length === entries.length
			? rows
			: (
					await db.execute<Saved>(sql`
		select input_key, output from conclusion
		where kind = 'assess' and fn_version = ${version}
			and input_key = any(${sql.param(entries.map(({ key }) => key))}::text[])`)
				).rows;
	const byKey = new Map(saved.map((row) => [row.input_key, row.output]));
	return keys.map((key) => {
		const result = byKey.get(key);
		if (!result) throw new Error("经历核验结果未保存");
		return result;
	});
}
