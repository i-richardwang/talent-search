/**
 * 外部招聘候选人批量导入契约：面向 ATS / 校招系统的标准化输入与逐行校验。
 *
 * 基础三表（`candidates`、`educations`、`experiences`）以 `candidate_id` 关联，
 * 可选的历史面试两表（`interviews`、`interview_rounds`）以 `candidate_id` 与 `process_id` 关联，
 * 导入管线在 `person_identity` 中按来源保存候选人编号，
 * 实现幂等重跑、保留多次投递历史并严格丢弃面试官身份字段。
 */

import { contactKeys } from "#/identity/contacts";
import { cleanContactText } from "#/ingestion/resume";
import { durationMonths } from "#/lib/dates";
import {
	EXPERIENCE_TYPES,
	type ExperienceType,
	isExperienceType,
} from "#/lib/experience";
import { localDate } from "#/lib/format";
import { EDUCATION_LADDER, educationRank, type RawRow } from "./contract";

const CANDIDATE_COLUMNS = [
	"candidate_id",
	"pool",
	"name",
	"recruitment",
	"education_level",
	"school",
	"major",
	"graduation_year",
	"school_tier",
	"overseas_educated",
	"phone",
	"email",
	"wechat",
] as const;

const EDUCATION_COLUMNS = [
	"candidate_id",
	"school",
	"major",
	"education_level",
	"school_tier",
	"overseas_educated",
	"start_date",
	"end_date",
	"graduation_year",
] as const;

const EXPERIENCE_COLUMNS = [
	"candidate_id",
	"type",
	"company",
	"title",
	"start_date",
	"end_date",
	"description",
] as const;

const INTERVIEW_COLUMNS = [
	"process_id",
	"candidate_id",
	"recruitment",
	"job_title",
	"job_seq_l1",
	"job_seq_l2",
	"target_level",
	"applied_at",
	"ended_at",
	"outcome",
	"outcome_reason",
	"overall_score",
	"evaluation_missing",
] as const;

const INTERVIEW_ROUND_COLUMNS = [
	"process_id",
	"round_no",
	"round_name",
	"interviewed_at",
	"result",
	"round_score",
	"dimension_scores",
	"comment",
	"strengths",
	"weaknesses",
	"risks",
] as const;

export type RecruitingCandidate = {
	candidate_id: string;
	pool: string;
	name: string;
	recruitment: string;
	education_level: "" | (typeof EDUCATION_LADDER)[number];
	education_rank: number | null;
	school: string;
	major: string;
	graduation_year: number | null;
	school_tier: string;
	overseas_educated: boolean | null;
	phone: string;
	email: string;
	wechat: string;
};

export type RecruitingEducation = {
	candidate_id: string;
	school: string;
	major: string;
	education_level: "" | (typeof EDUCATION_LADDER)[number];
	education_rank: number | null;
	school_tier: string;
	overseas_educated: boolean | null;
	start: string;
	end: string;
	start_date: string | null;
	end_date: string | null;
	graduation_year: number | null;
};

export type RecruitingExperience = {
	candidate_id: string;
	type: ExperienceType;
	company: string;
	title: string;
	start: string;
	end: string;
	start_date: string;
	end_date: string | null;
	months: number;
	description: string;
};

type RecruitingInterview = {
	process_id: string;
	candidate_id: string;
	recruitment: string;
	job_title: string;
	job_seq_l1: string;
	job_seq_l2: string;
	target_level: string;
	applied_at: string | null;
	ended_at: string | null;
	outcome: string;
	outcome_reason: string;
	overall_score: string;
	evaluation_missing: boolean;
	explicitMissing: boolean;
};

export type RecruitingInterviewRound = {
	process_id: string;
	round_no: number;
	round_name: string;
	interviewed_at: string | null;
	result: string;
	round_score: string;
	dimension_scores: Record<string, string | number> | null;
	comment: string;
	strengths: string;
	weaknesses: string;
	risks: string;
};

export type RecruitingBatch = {
	source: string;
	hasEducations: boolean;
	hasExperiences: boolean;
	hasInterviewRounds: boolean;
	asOf: string;
	candidates: RecruitingCandidate[];
	educations: RecruitingEducation[];
	experiences: RecruitingExperience[];
	interviews: RecruitingInterview[];
	interviewRounds: RecruitingInterviewRound[];
};

function rowError(
	table: string,
	index: number,
	column: string,
	detail: string,
): never {
	throw new Error(`${table} 第 ${index + 1} 行 ${column} ${detail}`);
}

function checkColumns(
	row: RawRow,
	columns: readonly string[],
	table: string,
	index: number,
) {
	const missing = columns.filter((column) => !Object.hasOwn(row, column));
	if (missing.length > 0)
		throw new Error(
			`${table} 第 ${index + 1} 行缺少契约列：${missing.join("、")}`,
		);
}

function text(value: unknown): string {
	if (value === null || value === undefined) return "";
	if (typeof value === "number")
		return Number.isFinite(value) ? String(value) : "";
	return String(value).trim();
}

function parseBool(
	row: RawRow,
	table: string,
	column: string,
	index: number,
): boolean | null {
	const value = row[column];
	if (typeof value === "boolean") return value;
	if (value === null || value === undefined || value === "") return null;
	rowError(table, index, column, `不是布尔值：${JSON.stringify(value)}`);
}

function parseEducationLevel(
	raw: string,
	table: string,
	index: number,
): "" | (typeof EDUCATION_LADDER)[number] {
	if (!raw) return "";
	if (educationRank(raw) === null)
		rowError(
			table,
			index,
			"education_level",
			`不在学历五档（${EDUCATION_LADDER.join("、")}）之内：${raw}`,
		);
	return raw as (typeof EDUCATION_LADDER)[number];
}

function parseGraduationYear(
	raw: unknown,
	table: string,
	index: number,
): number | null {
	if (raw === null || raw === undefined || raw === "") return null;
	const value =
		typeof raw === "number"
			? Number.isInteger(raw)
				? raw
				: Number.NaN
			: /^\d{4}$/.test(String(raw).trim())
				? Number(String(raw).trim())
				: Number.NaN;
	if (!Number.isInteger(value) || value < 1950 || value > 2100)
		rowError(table, index, "graduation_year", `无效：${JSON.stringify(raw)}`);
	return value;
}

/**
 * 解析年、年月或年月日（支持 YYYY / YYYY-MM / YYYY-MM-DD 与斜杠写法），校验真实日历日。
 * `allowFuture = false` 时拒绝晚于 `asOf` 的日期（年月末日落在 `asOf` 同月时截齐至 `asOf`）。
 */
function parseDateBoundary(
	raw: string,
	last: boolean,
	asOf: string,
	allowFuture: boolean,
	table: string,
	column: string,
	index: number,
): string {
	const normalized = raw.replaceAll("/", "-");
	const m = /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?$/.exec(normalized);
	if (!m) rowError(table, index, column, `日期格式无效：${raw}`);
	const year = Number(m[1]);
	const month = m[2] ? Number(m[2]) : last ? 12 : 1;
	const day = m[3]
		? Number(m[3])
		: last
			? new Date(Date.UTC(year, month, 0)).getUTCDate()
			: 1;
	const at = new Date(Date.UTC(year, month - 1, day));
	if (
		year < 1900 ||
		year > 2100 ||
		month < 1 ||
		month > 12 ||
		day < 1 ||
		at.getUTCFullYear() !== year ||
		at.getUTCMonth() !== month - 1 ||
		at.getUTCDate() !== day
	)
		rowError(table, index, column, `日期不存在：${raw}`);
	const iso = at.toISOString().slice(0, 10);
	if (!allowFuture && iso > asOf) {
		if (last && !m[3] && asOf.startsWith(normalized)) return asOf;
		rowError(table, index, column, `不能在未来（${raw} > ${asOf}）`);
	}
	return iso;
}

function yearFromDate(raw: string): number | null {
	const m = /^(\d{4})/.exec(raw.trim());
	if (!m) return null;
	const year = Number(m[1]);
	return year >= 1950 && year <= 2100 ? year : null;
}

function parseRoundNo(raw: unknown, index: number): number {
	const value =
		typeof raw === "number"
			? Number.isInteger(raw)
				? raw
				: Number.NaN
			: typeof raw === "string" && /^\d+$/.test(raw.trim())
				? Number(raw.trim())
				: Number.NaN;
	if (!Number.isInteger(value) || value < 1)
		rowError(
			"interview_rounds",
			index,
			"round_no",
			`须为正整数：${JSON.stringify(raw)}`,
		);
	return value;
}

function evaluationText(value: unknown): string {
	const original = text(value);
	const normalized = original.normalize("NFKC");
	const cleaned = cleanContactText(normalized)
		.replace(
			/(?:员工编号|员工号|工号|(?:employee|staff|emp)[ _-]*(?:id|no|number))[ \t]*[:=#]?[ \t]*[\w.-]+/gi,
			"",
		)
		.replace(
			/(?:面试官|评审人|考官|interviewer|reviewer)(?:姓名|签名)?[ \t]*[:=][ \t]*[^\n\r,。;:]+/gi,
			"",
		);
	if (cleaned === normalized) return original;
	return /[\p{L}\p{N}]/u.test(cleaned)
		? cleaned.replace(/^[\s,;:。]+|[\s,;:]+$/g, "")
		: "";
}

function parseDimensionScores(
	raw: unknown,
	index: number,
): Record<string, string | number> | null {
	if (raw === null || raw === undefined || raw === "") return null;
	if (typeof raw !== "object" || Array.isArray(raw))
		rowError(
			"interview_rounds",
			index,
			"dimension_scores",
			"须为扁平键值对象或空值",
		);
	const proto = Object.getPrototypeOf(raw);
	if (proto !== Object.prototype && proto !== null)
		rowError("interview_rounds", index, "dimension_scores", "须为普通对象");
	const entries = Object.entries(raw as Record<string, unknown>);
	if (entries.length === 0) return null;
	const out: Record<string, string | number> = {};
	for (const [key, value] of entries) {
		const name = key.trim();
		if (
			/(面试官|评审人|评委|考官|员工号|员工编号|工号|微信|邮箱|邮件|电话|手机|interviewer|reviewer|e[._ -]?mail|phone|mobile|wechat|(?:emp(?:loyee)?|staff)[ _-]*(?:id|no|number))/i.test(
				name.normalize("NFKC"),
			) ||
			cleanContactText(name) !== name.normalize("NFKC")
		)
			rowError(
				"interview_rounds",
				index,
				"dimension_scores",
				"维度名称含个人身份字段",
			);
		if (!name)
			rowError(
				"interview_rounds",
				index,
				"dimension_scores",
				"维度名称不能为空",
			);
		if (typeof value === "number") {
			if (!Number.isFinite(value))
				rowError(
					"interview_rounds",
					index,
					"dimension_scores",
					`维度「${name}」的分值无效：${String(value)}`,
				);
			out[name] = value;
		} else if (typeof value === "string") {
			const score = evaluationText(value);
			if (score) out[name] = score;
		} else {
			rowError(
				"interview_rounds",
				index,
				"dimension_scores",
				`维度「${name}」的值须为字符串或有限数字`,
			);
		}
	}
	return Object.keys(out).length ? out : null;
}

function roundHasEvaluation(round: RecruitingInterviewRound): boolean {
	return Boolean(
		round.comment ||
			round.strengths ||
			round.weaknesses ||
			round.risks ||
			round.round_score ||
			(round.dimension_scores &&
				Object.keys(round.dimension_scores).length > 0),
	);
}

/**
 * 校验并整理一批外部招聘候选人数据。任何契约缺列、非法枚举、日期格式错误、日期倒置、
 * 未来经历日期或孤立 `candidate_id` 都会立即抛出包含表名、行号和列名的错误。
 */
export function recruitingBatch(
	raw: {
		source: string;
		candidates: RawRow[];
		educations?: RawRow[];
		experiences?: RawRow[];
		interviews?: RawRow[];
		interview_rounds?: RawRow[];
	},
	asOf = localDate(new Date()),
	today = localDate(new Date()),
): RecruitingBatch {
	if (!/^\d{4}-\d{2}-\d{2}$/.test(asOf))
		throw new Error(`采集日期格式无效：${asOf}`);

	parseDateBoundary(asOf, false, today, false, "批次", "asOf", 0);
	const source = typeof raw.source === "string" ? raw.source.trim() : "";
	if (!source) throw new Error("批次 source 须为非空来源名");
	const contacts = new Set<string>();
	const candidateIds = new Set<string>();
	const candidates: RecruitingCandidate[] = raw.candidates.map((row, index) => {
		checkColumns(row, CANDIDATE_COLUMNS, "candidates", index);
		const candidate_id = text(row.candidate_id);
		if (!candidate_id)
			rowError("candidates", index, "candidate_id", "不能为空");
		if (candidateIds.has(candidate_id))
			rowError("candidates", index, "candidate_id", `重复：${candidate_id}`);
		candidateIds.add(candidate_id);
		for (const { kind, value } of contactKeys({
			phone: text(row.phone),
			email: text(row.email),
		})) {
			const key = `${kind}:${value}`;
			if (contacts.has(key))
				rowError("candidates", index, kind, "多个候选人共用联系方式");
			contacts.add(key);
		}

		const pool = text(row.pool);
		if (!pool) rowError("candidates", index, "pool", "不能为空");
		const name = text(row.name);
		if (!name) rowError("candidates", index, "name", "不能为空");
		const education_level = parseEducationLevel(
			text(row.education_level),
			"candidates",
			index,
		);
		const graduation_year = parseGraduationYear(
			row.graduation_year,
			"candidates",
			index,
		);
		const overseas_educated = parseBool(
			row,
			"candidates",
			"overseas_educated",
			index,
		);

		return {
			candidate_id,
			pool,
			name,
			recruitment: text(row.recruitment),
			education_level,
			education_rank: educationRank(education_level),
			school: text(row.school),
			major: text(row.major),
			graduation_year,
			school_tier: text(row.school_tier),
			overseas_educated,
			phone: text(row.phone),
			email: text(row.email),
			wechat: text(row.wechat),
		};
	});

	const educations: RecruitingEducation[] = (raw.educations ?? []).map(
		(row, index) => {
			checkColumns(row, EDUCATION_COLUMNS, "educations", index);
			const candidate_id = text(row.candidate_id);
			if (!candidate_id)
				rowError("educations", index, "candidate_id", "不能为空");
			if (!candidateIds.has(candidate_id))
				rowError(
					"educations",
					index,
					"candidate_id",
					`在 candidates 中不存在：${candidate_id}`,
				);
			const school = text(row.school);
			const major = text(row.major);
			const education_level = parseEducationLevel(
				text(row.education_level),
				"educations",
				index,
			);
			if (!school && !major && !education_level)
				rowError("educations", index, "school", "学校、专业和学历不能同时为空");
			const start = text(row.start_date);
			const end = text(row.end_date);
			const start_date = start
				? parseDateBoundary(
						start,
						false,
						asOf,
						true,
						"educations",
						"start_date",
						index,
					)
				: null;
			const end_date =
				end && end !== "至今"
					? parseDateBoundary(
							end,
							true,
							asOf,
							true,
							"educations",
							"end_date",
							index,
						)
					: null;
			if (start_date && end_date && end_date < start_date)
				rowError(
					"educations",
					index,
					"end_date",
					`早于开始日期（${end} < ${start}）`,
				);
			const graduation_year =
				parseGraduationYear(row.graduation_year, "educations", index) ??
				(end && end !== "至今" ? yearFromDate(end) : null);

			return {
				candidate_id,
				school,
				major,
				education_level,
				education_rank: educationRank(education_level),
				school_tier: text(row.school_tier),
				overseas_educated: parseBool(
					row,
					"educations",
					"overseas_educated",
					index,
				),
				start,
				end,
				start_date,
				end_date,
				graduation_year,
			};
		},
	);

	const experiences: RecruitingExperience[] = (raw.experiences ?? []).map(
		(row, index) => {
			checkColumns(row, EXPERIENCE_COLUMNS, "experiences", index);
			const candidate_id = text(row.candidate_id);
			if (!candidate_id)
				rowError("experiences", index, "candidate_id", "不能为空");
			if (!candidateIds.has(candidate_id))
				rowError(
					"experiences",
					index,
					"candidate_id",
					`在 candidates 中不存在：${candidate_id}`,
				);
			const rawType = text(row.type) || "work";
			if (!isExperienceType(rawType))
				rowError(
					"experiences",
					index,
					"type",
					`无效（应为 ${EXPERIENCE_TYPES.join(" / ")}）：${rawType}`,
				);
			const company = text(row.company);
			const title = text(row.title);
			if (!company && !title)
				rowError("experiences", index, "title", "公司和岗位不能同时为空");
			const start = text(row.start_date);
			if (!start) rowError("experiences", index, "start_date", "不能为空");
			const start_date = parseDateBoundary(
				start,
				false,
				asOf,
				false,
				"experiences",
				"start_date",
				index,
			);
			const endRaw = text(row.end_date);
			const ongoing = !endRaw || endRaw === "至今";
			const end_date = ongoing
				? null
				: parseDateBoundary(
						endRaw,
						true,
						asOf,
						false,
						"experiences",
						"end_date",
						index,
					);
			if (end_date && end_date < start_date)
				rowError(
					"experiences",
					index,
					"end_date",
					`早于开始日期（${endRaw} < ${start}）`,
				);
			return {
				candidate_id,
				type: rawType,
				company,
				title,
				start,
				end: ongoing ? "至今" : endRaw,
				start_date,
				end_date,
				months: durationMonths(
					new Date(start_date),
					new Date(end_date ?? asOf),
				),
				description: text(row.description),
			};
		},
	);

	const processIds = new Set<string>();
	const rawInterviews = (raw.interviews ?? []).map((row, index) => {
		checkColumns(row, INTERVIEW_COLUMNS, "interviews", index);
		const process_id = text(row.process_id);
		if (!process_id) rowError("interviews", index, "process_id", "不能为空");
		if (processIds.has(process_id))
			rowError("interviews", index, "process_id", `重复：${process_id}`);
		processIds.add(process_id);

		const candidate_id = text(row.candidate_id);
		if (!candidate_id)
			rowError("interviews", index, "candidate_id", "不能为空");
		if (!candidateIds.has(candidate_id))
			rowError(
				"interviews",
				index,
				"candidate_id",
				`在 candidates 中不存在：${candidate_id}`,
			);

		const appliedRaw = text(row.applied_at);
		const endedRaw = text(row.ended_at);
		const applied_at = appliedRaw
			? parseDateBoundary(
					appliedRaw,
					false,
					asOf,
					false,
					"interviews",
					"applied_at",
					index,
				)
			: null;
		const ended_at = endedRaw
			? parseDateBoundary(
					endedRaw,
					true,
					asOf,
					false,
					"interviews",
					"ended_at",
					index,
				)
			: null;
		if (applied_at && ended_at && ended_at < applied_at)
			rowError(
				"interviews",
				index,
				"ended_at",
				`早于投递日期（${endedRaw} < ${appliedRaw}）`,
			);
		const explicitMissing = parseBool(
			row,
			"interviews",
			"evaluation_missing",
			index,
		);

		// 显式只提取契约字段，任何额外列（含面试官身份列）一律丢弃。
		return {
			process_id,
			candidate_id,
			recruitment: text(row.recruitment),
			job_title: text(row.job_title),
			job_seq_l1: text(row.job_seq_l1),
			job_seq_l2: text(row.job_seq_l2),
			target_level: text(row.target_level),
			applied_at,
			ended_at,
			outcome: text(row.outcome),
			outcome_reason: evaluationText(row.outcome_reason),
			overall_score: text(row.overall_score),
			explicitMissing,
		};
	});

	const processes = new Map(rawInterviews.map((p) => [p.process_id, p]));
	const seenRounds = new Set<string>();
	const evaluatedProcesses = new Set<string>();
	const interviewRounds: RecruitingInterviewRound[] = (
		raw.interview_rounds ?? []
	).map((row, index) => {
		checkColumns(row, INTERVIEW_ROUND_COLUMNS, "interview_rounds", index);
		const process_id = text(row.process_id);
		if (!process_id)
			rowError("interview_rounds", index, "process_id", "不能为空");
		const process = processes.get(process_id);
		if (!process)
			rowError(
				"interview_rounds",
				index,
				"process_id",
				`在 interviews 中不存在：${process_id}`,
			);
		const round_no = parseRoundNo(row.round_no, index);
		const roundKey = `${process_id}\u0000${round_no}`;
		if (seenRounds.has(roundKey))
			rowError(
				"interview_rounds",
				index,
				"round_no",
				`在流程 ${process_id} 中重复：${round_no}`,
			);
		seenRounds.add(roundKey);

		const interviewedRaw = text(row.interviewed_at);
		let interviewed_at = interviewedRaw
			? parseDateBoundary(
					interviewedRaw,
					false,
					asOf,
					false,
					"interview_rounds",
					"interviewed_at",
					index,
				)
			: null;
		if (interviewed_at) {
			const latest = parseDateBoundary(
				interviewedRaw,
				true,
				asOf,
				false,
				"interview_rounds",
				"interviewed_at",
				index,
			);
			if (process.applied_at && latest < process.applied_at)
				rowError("interview_rounds", index, "interviewed_at", "早于投递日期");
			if (process.ended_at && interviewed_at > process.ended_at)
				rowError("interview_rounds", index, "interviewed_at", "晚于结束日期");
			if (process.applied_at && interviewed_at < process.applied_at)
				interviewed_at = process.applied_at;
		}
		const dimension_scores = parseDimensionScores(row.dimension_scores, index);

		// 显式只提取契约字段，任何额外列（含面试官身份列）一律丢弃。
		const parsed: RecruitingInterviewRound = {
			process_id,
			round_no,
			round_name: text(row.round_name),
			interviewed_at,
			result: text(row.result),
			round_score: text(row.round_score),
			dimension_scores,
			comment: evaluationText(row.comment),
			strengths: evaluationText(row.strengths),
			weaknesses: evaluationText(row.weaknesses),
			risks: evaluationText(row.risks),
		};
		if (roundHasEvaluation(parsed)) evaluatedProcesses.add(process_id);
		return parsed;
	});

	const interviews: RecruitingInterview[] = rawInterviews.map(
		({ explicitMissing, ...rest }) => ({
			...rest,
			explicitMissing: explicitMissing === true,
			evaluation_missing:
				explicitMissing === true ||
				(!rest.overall_score && !evaluatedProcesses.has(rest.process_id)),
		}),
	);

	return {
		source,
		hasEducations: raw.educations !== undefined,
		hasExperiences: raw.experiences !== undefined,
		hasInterviewRounds: raw.interview_rounds !== undefined,
		asOf,
		candidates,
		educations,
		experiences,
		interviews,
		interviewRounds,
	};
}
