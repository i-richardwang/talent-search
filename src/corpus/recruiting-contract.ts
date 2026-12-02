/**
 * 外部招聘候选人批量导入契约：面向 ATS / 校招系统的标准化输入与逐行校验。
 *
 * 三张表（`candidates`、`educations`、`experiences`）以 `candidate_id` 关联，
 * 导入管线在 `person_identity` 中以 `kind = 'candidate_id'` 保留该外部标识，
 * 实现幂等重跑与后续按 `candidate_id` 扩展其他招聘记录。
 */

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

export type RecruitingBatch = {
	asOf: string;
	candidates: RecruitingCandidate[];
	educations: RecruitingEducation[];
	experiences: RecruitingExperience[];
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

/**
 * 校验并整理一批外部招聘候选人数据。任何契约缺列、非法枚举、日期格式错误、日期倒置、
 * 未来经历日期或孤立 `candidate_id` 都会立即抛出包含表名、行号和列名的错误。
 */
export function recruitingBatch(
	raw: {
		candidates: RawRow[];
		educations?: RawRow[];
		experiences?: RawRow[];
	},
	asOf = localDate(new Date()),
): RecruitingBatch {
	if (!/^\d{4}-\d{2}-\d{2}$/.test(asOf))
		throw new Error(`采集日期格式无效：${asOf}`);

	const candidateIds = new Set<string>();
	const candidates: RecruitingCandidate[] = raw.candidates.map((row, index) => {
		checkColumns(row, CANDIDATE_COLUMNS, "candidates", index);
		const candidate_id = text(row.candidate_id);
		if (!candidate_id)
			rowError("candidates", index, "candidate_id", "不能为空");
		if (candidateIds.has(candidate_id))
			rowError("candidates", index, "candidate_id", `重复：${candidate_id}`);
		candidateIds.add(candidate_id);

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

	return { asOf, candidates, educations, experiences };
}
