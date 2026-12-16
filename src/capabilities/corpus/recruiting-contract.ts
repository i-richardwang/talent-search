import { contactKeys } from "#/capabilities/ingestion/contacts";
import { cleanContactText } from "#/capabilities/ingestion/resume";
import { dateBoundary, durationMonths } from "#/kernel/dates";
import {
	EDUCATION_LADDER,
	educationRank,
	parseGraduationYear,
	yearOfGraduationDate,
} from "#/kernel/education";
import {
	EXPERIENCE_TYPES,
	type ExperienceType,
	isExperienceType,
} from "#/kernel/experience";
import { localDate } from "#/kernel/format";
import { type ProfileVisibility, profileRangeOf } from "#/kernel/visibility";
import type { RawRow } from "./contract";

const CANDIDATE_COLUMNS = [
	"candidate_id",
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

type EducationSummary = {
	school: string;
	major: string;
	education_level: "" | (typeof EDUCATION_LADDER)[number];
	graduation_year: number | null;
	school_tier: string;
	overseas_educated: boolean | null;
};
export type RecruitingCandidate = EducationSummary & {
	candidate_id: string;
	/** 可选列，缺省为全公司可见；指定组织可见时 org_path 必填。 */
	visibility: ProfileVisibility;
	org_path: string | null;
	name: string;
	recruitment: string;
	phone: string;
	email: string;
	wechat: string;
};
export type RecruitingEducation = EducationSummary & {
	candidate_id: string;
	education_rank: number | null;
	start: string;
	end: string;
	start_date: string | null;
	end_date: string | null;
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

const columns = {
	candidates: CANDIDATE_COLUMNS,
	educations: EDUCATION_COLUMNS,
	experiences: EXPERIENCE_COLUMNS,
	interviews: INTERVIEW_COLUMNS,
	interview_rounds: INTERVIEW_ROUND_COLUMNS,
};

type Table = keyof typeof columns;

function text(value: unknown): string {
	if (typeof value === "number" && !Number.isFinite(value)) return "";
	return String(value ?? "").trim();
}

function batchDate(value: string, edge: "start" | "end", asOf: string | null) {
	const normalized = value.replaceAll("/", "-");
	const date = dateBoundary(normalized, edge, asOf);
	if (date < "1900-01-01" || date > "2100-12-31") throw new Error("日期不存在");
	return date;
}

class BatchRow {
	constructor(
		readonly table: Table,
		readonly index: number,
		readonly values: RawRow,
	) {
		if (!values || typeof values !== "object" || Array.isArray(values))
			throw new Error(`${table} 第 ${index + 1} 行须为对象`);
		const missing = columns[table].filter((col) => !Object.hasOwn(values, col));
		if (missing.length)
			throw new Error(
				`${table} 第 ${index + 1} 行缺少契约列：${missing.join("、")}`,
			);
	}
	fail(column: string, detail: string): never {
		throw new Error(
			`${this.table} 第 ${this.index + 1} 行 ${column} ${detail}`,
		);
	}
	text(column: string) {
		return text(this.values[column]);
	}
	evaluation(column: string) {
		return evaluationText(this.values[column]);
	}

	required(column: string) {
		return this.text(column) || this.fail(column, "不能为空");
	}
	unique(column: string, seen: Set<string>) {
		const id = this.required(column);
		if (seen.has(id)) this.fail(column, "重复");
		seen.add(id);
		return id;
	}
	candidate(ids: Set<string>) {
		const id = this.required("candidate_id");
		if (!ids.has(id)) this.fail("candidate_id", "在 candidates 中不存在");
		return id;
	}
	bool(column: string) {
		const value = this.values[column];
		if (typeof value === "boolean") return value;
		if (value == null || value === "") return null;
		return this.fail(column, "不是布尔值");
	}
	date(column: string, edge: "start" | "end", asOf: string | null) {
		try {
			return batchDate(this.text(column), edge, asOf);
		} catch (error) {
			return this.fail(
				column,
				error instanceof Error ? error.message : "日期无效",
			);
		}
	}
	range() {
		try {
			const range = profileRangeOf(
				this.text("visibility"),
				this.text("org_path"),
			);
			return { visibility: range.visibility, org_path: range.orgPath };
		} catch (error) {
			return this.fail(
				"visibility",
				error instanceof Error ? error.message : "无效",
			);
		}
	}
	education(): EducationSummary {
		const raw = this.text("education_level");
		const education_level =
			EDUCATION_LADDER.find((level) => level === raw) ?? "";
		if (raw && !education_level)
			this.fail(
				"education_level",
				`不在学历五档（${EDUCATION_LADDER.join("、")}）之内`,
			);
		const graduation_year = parseGraduationYear(this.values.graduation_year);
		if (graduation_year === "invalid")
			return this.fail("graduation_year", "无效");
		return {
			education_level,
			graduation_year,
			school: this.text("school"),
			major: this.text("major"),
			school_tier: this.text("school_tier"),
			overseas_educated: this.bool("overseas_educated"),
		};
	}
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
			/(?:面试官|评审人|评委|考官|interviewer|reviewer)(?:姓名|签名|[ _-]*(?:name|id))?[ \t]*[:=][ \t]*[^\n\r,。;:]+/gi,
			"",
		);
	if (cleaned === normalized) return original;
	return /[\p{L}\p{N}]/u.test(cleaned)
		? cleaned.replace(/^[\s,;:。]+|[\s,;:]+$/g, "")
		: "";
}

function parseDimensionScores(
	row: BatchRow,
): RecruitingInterviewRound["dimension_scores"] {
	const raw = row.values.dimension_scores;
	if (raw == null || raw === "") return null;
	const fail = (message: string): never =>
		row.fail("dimension_scores", message);
	if (typeof raw !== "object" || Array.isArray(raw))
		return fail("须为扁平键值对象或空值");
	const proto = Object.getPrototypeOf(raw);
	if (proto !== Object.prototype && proto !== null) return fail("须为普通对象");
	const scores = new Map<string, string | number>();
	for (const [key, value] of Object.entries(raw)) {
		const name = key.trim();
		const normalized = name.normalize("NFKC");
		if (!name) fail("维度名称不能为空");
		if (
			/(面试官|评审人|评委|考官|员工号|员工编号|工号|微信|邮箱|邮件|电话|手机|interviewer|reviewer|e[._ -]?mail|phone|mobile|wechat|(?:emp(?:loyee)?|staff)[ _-]*(?:id|no|number))/i.test(
				normalized,
			) ||
			cleanContactText(normalized) !== normalized
		)
			fail("维度名称含个人身份字段");
		if (typeof value === "string") {
			const score = evaluationText(value);
			if (score) scores.set(name, score);
		} else if (typeof value === "number" && Number.isFinite(value))
			scores.set(name, value);
		else fail("维度分值须为字符串或有限数字");
	}
	return scores.size ? Object.fromEntries(scores) : null;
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

function candidateOf(
	row: BatchRow,
	ids: Set<string>,
	contacts: Set<string>,
): RecruitingCandidate {
	const candidate_id = row.unique("candidate_id", ids);
	const phone = row.text("phone"),
		email = row.text("email");
	for (const { kind, value } of contactKeys({ phone, email })) {
		const key = `${kind}:${value}`;
		if (contacts.has(key)) row.fail(kind, "多个候选人共用联系方式");
		contacts.add(key);
	}
	return {
		candidate_id,
		...row.range(),
		name: row.required("name"),
		recruitment: row.text("recruitment"),
		...row.education(),
		phone,
		email,
		wechat: row.text("wechat"),
	};
}

function educationOf(row: BatchRow, ids: Set<string>): RecruitingEducation {
	const candidate_id = row.candidate(ids);
	const ed = row.education();
	if (!ed.school && !ed.major && !ed.education_level)
		row.fail("school", "学校、专业和学历不能同时为空");
	const start = row.text("start_date"),
		end = row.text("end_date");
	const start_date = start ? row.date("start_date", "start", null) : null;
	const end_date =
		end && end !== "至今" ? row.date("end_date", "end", null) : null;
	if (start_date && end_date && end_date < start_date)
		row.fail("end_date", "早于开始日期");
	return {
		candidate_id,
		...ed,
		education_rank: educationRank(ed.education_level),
		start,
		end,
		start_date,
		end_date,
		graduation_year: ed.graduation_year ?? yearOfGraduationDate(end_date),
	};
}

function experienceOf(
	row: BatchRow,
	ids: Set<string>,
	asOf: string,
): RecruitingExperience {
	const candidate_id = row.candidate(ids);
	const type = row.text("type") || "work";
	if (!isExperienceType(type))
		return row.fail("type", `无效（应为 ${EXPERIENCE_TYPES.join(" / ")}）`);
	const company = row.text("company"),
		title = row.text("title");
	if (!company && !title) row.fail("title", "公司和岗位不能同时为空");
	const start = row.required("start_date"),
		end = row.text("end_date") || "至今";
	const start_date = row.date("start_date", "start", asOf);
	const end_date = end === "至今" ? null : row.date("end_date", "end", asOf);
	if (end_date && end_date < start_date) row.fail("end_date", "早于开始日期");
	return {
		candidate_id,
		type,
		company,
		title,
		start,
		end,
		start_date,
		end_date,
		months: durationMonths(new Date(start_date), new Date(end_date ?? asOf)),
		description: row.text("description"),
	};
}

function interviewOf(
	row: BatchRow,
	candidates: Set<string>,
	processes: Set<string>,
	asOf: string,
) {
	const process_id = row.unique("process_id", processes),
		candidate_id = row.candidate(candidates);
	const applied_at = row.text("applied_at")
		? row.date("applied_at", "start", asOf)
		: null;
	const ended_at = row.text("ended_at")
		? row.date("ended_at", "end", asOf)
		: null;
	if (applied_at && ended_at && ended_at < applied_at)
		row.fail("ended_at", "早于投递日期");

	return {
		process_id,
		candidate_id,
		recruitment: row.evaluation("recruitment"),
		job_title: row.evaluation("job_title"),
		job_seq_l1: row.evaluation("job_seq_l1"),
		job_seq_l2: row.evaluation("job_seq_l2"),
		target_level: row.evaluation("target_level"),
		applied_at,
		ended_at,
		outcome: row.evaluation("outcome"),
		outcome_reason: row.evaluation("outcome_reason"),
		overall_score: row.evaluation("overall_score"),
		explicitMissing: row.bool("evaluation_missing") === true,
	};
}

function roundOf(
	row: BatchRow,
	processes: Map<string, ReturnType<typeof interviewOf>>,
	seen: Set<string>,
	asOf: string,
): RecruitingInterviewRound {
	const process_id = row.required("process_id");
	const process = processes.get(process_id);
	if (!process) return row.fail("process_id", "在 interviews 中不存在");
	const raw = row.values.round_no;
	const round_no =
		typeof raw === "number" ||
		(typeof raw === "string" && /^\d+$/.test(raw.trim()))
			? Number(raw)
			: NaN;
	if (!Number.isSafeInteger(round_no) || round_no < 1 || round_no > 2147483647)
		row.fail("round_no", "须为正整数且在数据库整数范围内");
	const key = `${process_id}\u0000${round_no}`;
	if (seen.has(key)) row.fail("round_no", "在同一流程中重复");
	seen.add(key);
	let interviewed_at = null;
	if (row.text("interviewed_at")) {
		interviewed_at = row.date("interviewed_at", "start", asOf);
		const latest = row.date("interviewed_at", "end", asOf);
		if (process.applied_at && latest < process.applied_at)
			row.fail("interviewed_at", "早于投递日期");
		if (process.ended_at && interviewed_at > process.ended_at)
			row.fail("interviewed_at", "晚于结束日期");
		if (process.applied_at && interviewed_at < process.applied_at)
			interviewed_at = process.applied_at;
	}

	return {
		process_id,
		round_no,
		round_name: row.evaluation("round_name"),
		interviewed_at,
		result: row.evaluation("result"),
		round_score: row.evaluation("round_score"),
		dimension_scores: parseDimensionScores(row),
		comment: row.evaluation("comment"),
		strengths: row.evaluation("strengths"),
		weaknesses: row.evaluation("weaknesses"),
		risks: row.evaluation("risks"),
	};
}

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
	if (!/^\d{4}-\d{2}-\d{2}$/.test(asOf)) throw new Error("采集日期格式无效");
	batchDate(asOf, "start", today);
	const source = typeof raw.source === "string" ? raw.source.trim() : "";
	if (!source) throw new Error("批次 source 须为非空来源名");
	function rows<T>(table: Table, parse: (row: BatchRow) => T): T[] {
		const records = raw[table];
		if (records === undefined && table !== "candidates") return [];
		if (!Array.isArray(records)) throw new Error(`${table} 须为行数组`);
		return records.map((values, i) => parse(new BatchRow(table, i, values)));
	}
	const ids = new Set<string>(),
		contacts = new Set<string>(),
		processIds = new Set<string>(),
		roundKeys = new Set<string>();
	const candidates = rows("candidates", (row) =>
		candidateOf(row, ids, contacts),
	);
	const educations = rows("educations", (row) => educationOf(row, ids));
	const experiences = rows("experiences", (row) =>
		experienceOf(row, ids, asOf),
	);
	const processes = rows("interviews", (row) =>
		interviewOf(row, ids, processIds, asOf),
	);
	const byId = new Map(processes.map((p) => [p.process_id, p]));
	const interviewRounds = rows("interview_rounds", (row) =>
		roundOf(row, byId, roundKeys, asOf),
	);
	const evaluated = new Set(
		interviewRounds.filter(roundHasEvaluation).map((r) => r.process_id),
	);
	const interviews = processes.map((p) => ({
		...p,
		evaluation_missing:
			p.explicitMissing || (!p.overall_score && !evaluated.has(p.process_id)),
	}));
	return {
		source,
		asOf,
		candidates,
		educations,
		experiences,
		interviews,
		interviewRounds,
		hasEducations: raw.educations !== undefined,
		hasExperiences: raw.experiences !== undefined,
		hasInterviewRounds: raw.interview_rounds !== undefined,
	};
}
