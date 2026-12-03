import { z } from "zod";
import { EDUCATION_LADDER, educationRank } from "#/corpus/contract";
import { dateBoundary, durationMonths } from "#/lib/dates";
import { highestEducation, yearOfGraduationDate } from "#/lib/education";
import { EXPERIENCE_TYPES, type ExperienceType } from "#/lib/experience";

const label = z.string().trim().max(256);
const period = z.string().trim().max(20);
const educationEntry = z.object({
	school: label,
	major: label.default(""),
	education: z.enum(["", ...EDUCATION_LADDER]).default(""),
	schoolTier: label.default(""),
	overseas: z.boolean().nullable().default(null),
	start: period.default(""),
	end: period.default(""),
	graduationYear: z.int().min(1950).max(2100).nullable().optional(),
});
const work = z.object({
	type: z.enum(EXPERIENCE_TYPES).optional(),
	company: label,
	title: label,
	description: z.string().trim().max(64000),
	start: period,
	end: period,
});
export const resumeSchema = z.object({
	name: label.min(1),
	school: label,
	major: label.optional(),
	graduationYear: z.int().min(1950).max(2100).nullable().optional(),
	schoolTier: label.optional(),
	overseas: z.boolean().nullable().optional(),
	recruitment: label.optional(),
	education: z.enum(["", ...EDUCATION_LADDER]),
	educations: z.array(educationEntry).max(20).optional(),
	contacts: z.object({ phone: label, email: label, wechat: label }),
	experiences: z.array(work).max(200),
	reviewReason: z.string().trim().max(200).optional(),
});
export type Resume = z.infer<typeof resumeSchema>;

/** 没写明原因时为什么要人确认：人才库里有相似的人，或者经历和日期不全。 */
export const REVIEW_REASON = {
	identity: "请核对是否为同一人",
	dates: "请核对简历中的经历和日期",
} as const;
type Contacts = Resume["contacts"];

type EducationSummary = Pick<
	Resume,
	| "school"
	| "major"
	| "education"
	| "graduationYear"
	| "schoolTier"
	| "overseas"
>;

// 只有描述同一段教育的摘要才可补齐该段缺少的字段。
export function educationSummary(
	summary: EducationSummary,
	stages: Resume["educations"],
): EducationSummary {
	const best = highestEducation(stages ?? []);
	if (!best) return summary;
	const stage = {
		...best,
		graduationYear: best.graduationYear ?? yearOfGraduationDate(best.end),
	};
	const compatible = (
		["school", "major", "education", "graduationYear"] as const
	).every((key) => !summary[key] || !stage[key] || summary[key] === stage[key]);
	const fallback = compatible ? summary : undefined;
	return {
		school: best.school || fallback?.school || "",
		major: best.major || fallback?.major || "",
		education: best.education || fallback?.education || "",
		graduationYear: stage.graduationYear ?? fallback?.graduationYear ?? null,
		schoolTier: best.schoolTier || fallback?.schoolTier || "",
		overseas: best.overseas ?? fallback?.overseas ?? null,
	};
}

export function experienceTypeOf(
	e: Pick<Resume["experiences"][number], "type">,
): ExperienceType {
	return e.type ?? "work";
}

const EMAIL = /[\w.%+-]+\s*@\s*[\w.-]+\s*\.\s*[a-z]{2,}/gi;
const PHONE =
	/(?<!\d)(?:\+?\d{1,4}[ ()-]*)?(?:\(?\d{2,4}\)?[ .-]*)?\d(?:[ -]?\d){6,13}(?!\d)/g;
const CONTACT_FIELD =
	/(?:微信(?:号)?|微讯|we\s*chat(?:\s+id)?|wx(?:id)?|vx|电子邮箱|手机号|联系电话|e-?mail|电话|联系方式)[ \t]*[:=][ \t]*[^\r\n,。;]+/gi;
const WECHAT_HANDLE =
	/(?:微信(?:号)?|微讯|we[ \t]*chat(?:[ \t]+id)?|\bwx(?:id)?\b|\bvx\b)[ \t]*(?:为|是)?[ \t]*[a-z\d][\w.-]*/gi;
export function cleanContactText(text: string, contacts?: Contacts) {
	let result = text
		.normalize("NFKC")
		.replace(CONTACT_FIELD, "")
		.replace(WECHAT_HANDLE, "");
	for (const raw of contacts ? Object.values(contacts) : []) {
		const value = raw.normalize("NFKC").trim();
		if (value)
			result = result.replaceAll(
				new RegExp(value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"),
				"",
			);
	}
	return result.replace(EMAIL, "").replace(PHONE, "").trim();
}
export function cleanExperience<
	T extends Pick<
		Resume["experiences"][number],
		"company" | "title" | "description"
	>,
>(job: T, contacts: Contacts): T {
	return {
		...job,
		company: cleanContactText(job.company, contacts),
		title: cleanContactText(job.title, contacts),
		description: cleanContactText(job.description, contacts),
	};
}
export function sanitized(r: Resume): Resume {
	return {
		...r,
		...educationSummary(r, r.educations),
		experiences: r.experiences.map((job) => cleanExperience(job, r.contacts)),
	};
}

type CheckedDate = { date: string | null; error?: string; missing?: true };

function checkedDate(
	raw: string,
	field: "start" | "end",
	asOf: string,
	required: boolean,
): CheckedDate {
	const value = raw.trim();
	if (!value) {
		const error =
			field === "start"
				? "请填写开始日期"
				: "请填写结束日期，仍在职的标为「至今」";
		return { date: null, error: required ? error : undefined, missing: true };
	}
	if (field === "end" && value === "至今") return { date: null };
	try {
		return { date: dateBoundary(value, field, asOf) };
	} catch (error) {
		return { date: null, error: (error as Error).message };
	}
}

/** 草稿允许留空，发布需要完整起止日期；界面与发布使用简历采集日。 */
export function experienceDates(
	job: Pick<Resume["experiences"][number], "start" | "end">,
	asOf: string,
	stage: "draft" | "publish" = "publish",
) {
	const start = checkedDate(job.start, "start", asOf, stage === "publish");
	const end = checkedDate(job.end, "end", asOf, stage === "publish");
	if (start.date && end.date && end.date < start.date)
		return { start, end: { ...end, error: "结束日期早于开始日期" } };
	return { start, end };
}

export function periods(
	r: Resume,
	asOf: string,
	stage: "draft" | "publish" = "publish",
) {
	return r.experiences.flatMap((e, i) => {
		const { start, end } = experienceDates(e, asOf, stage);
		const error = start.error ?? end.error;
		if (error) throw new Error(`第 ${i + 1} 段：${error}`);
		if (!start.date || end.missing) return [];
		return [
			{
				...e,
				experienceType: experienceTypeOf(e),
				startDate: start.date,
				endDate: end.date,
				months: durationMonths(
					new Date(start.date),
					new Date(end.date ?? asOf),
				),
			},
		];
	});
}

type NormalizedEducation = {
	school: string;
	major: string;
	educationLevel: string;
	educationRank: number | null;
	schoolTier: string;
	overseasEducated: boolean | null;
	startDate: string | null;
	endDate: string | null;
	graduationYear: number | null;
};

/** 校验并归一化简历中的教育经历；无多段教育时，如有顶层学历信息则生成一条对应记录。 */
export function educationRowsOf(r: Resume): NormalizedEducation[] {
	const raw = r.educations ?? [];
	const rows: NormalizedEducation[] = [];
	for (const [i, item] of raw.entries()) {
		const school = item.school.trim();
		const major = item.major.trim();
		const educationLevel = item.education;
		if (!school && !major && !educationLevel) continue;
		const startRaw = item.start.trim();
		const endRaw = item.end.trim();
		let startDate: string | null = null;
		let endDate: string | null = null;
		try {
			if (startRaw) startDate = dateBoundary(startRaw, "start", null);
			if (endRaw && endRaw !== "至今")
				endDate = dateBoundary(endRaw, "end", null);
		} catch (error) {
			throw new Error(`第 ${i + 1} 段教育：${(error as Error).message}`);
		}
		if (startDate && endDate && endDate < startDate)
			throw new Error(`第 ${i + 1} 段教育：结束日期早于开始日期`);
		const graduationYear = item.graduationYear ?? yearOfGraduationDate(endDate);
		rows.push({
			school,
			major,
			educationLevel,
			educationRank: educationRank(educationLevel),
			schoolTier: item.schoolTier.trim(),
			overseasEducated: item.overseas ?? null,
			startDate,
			endDate,
			graduationYear,
		});
	}
	if (rows.length > 0) return rows;
	const school = r.school.trim();
	const major = r.major?.trim() ?? "";
	const educationLevel = r.education;
	if (!school && !major && !educationLevel) return [];
	return [
		{
			school,
			major,
			educationLevel,
			educationRank: educationRank(educationLevel),
			schoolTier: r.schoolTier?.trim() ?? "",
			overseasEducated: r.overseas ?? null,
			startDate: null,
			endDate: null,
			graduationYear: r.graduationYear ?? null,
		},
	];
}
