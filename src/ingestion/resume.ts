import { z } from "zod";
import { EDUCATION_LADDER, educationRank } from "#/corpus/contract";
import { durationMonths } from "#/lib/dates";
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
type Contacts = Resume["contacts"];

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
export function sanitized(r: Resume): Resume {
	return {
		...r,
		experiences: r.experiences.map((e) => ({
			...e,
			company: cleanContactText(e.company, r.contacts),
			title: cleanContactText(e.title, r.contacts),
			description: cleanContactText(e.description, r.contacts),
		})),
	};
}

// 保留简历原始粒度。月和年用所在区间边界算时长，展示仍使用原始粒度。
function boundary(
	value: string,
	last: boolean,
	asOf: string,
	allowFuture = false,
) {
	const m = /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?$/.exec(value);
	if (!m) throw new Error("日期请填写年、年月或年月日");
	const year = Number(m[1]),
		month = m[2] ? Number(m[2]) : last ? 12 : 1;
	const day = m[3]
		? Number(m[3])
		: last
			? new Date(Date.UTC(year, month, 0)).getUTCDate()
			: 1;
	if (
		year < 1000 ||
		month < 1 ||
		month > 12 ||
		day < 1 ||
		new Date(Date.UTC(year, month - 1, day)).getUTCMonth() !== month - 1
	)
		throw new Error("日期不存在");
	const date = new Date(Date.UTC(year, month - 1, day))
		.toISOString()
		.slice(0, 10);
	if (!allowFuture && date > asOf) {
		if (last && !m[3] && asOf.startsWith(value)) return asOf;
		throw new Error("经历日期不能在未来");
	}
	return date;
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
				: "请填写结束日期，仍在职请填「至今」";
		return { date: null, error: required ? error : undefined, missing: true };
	}
	if (field === "end" && value === "至今") return { date: null };
	try {
		return { date: boundary(value, field === "end", asOf) };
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

function yearFromPeriod(raw: string): number | null {
	const m = /^(\d{4})(?:-\d{2}(?:-\d{2})?)?$/.exec(raw.trim());
	if (!m) return null;
	const year = Number(m[1]);
	return year >= 1950 && year <= 2100 ? year : null;
}

/** 校验并归一化简历中的教育经历；无多段教育时，如有顶层学历信息则生成一条对应记录。 */
export function educationRowsOf(
	r: Resume,
	asOf: string,
): NormalizedEducation[] {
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
			if (startRaw) startDate = boundary(startRaw, false, asOf, true);
			if (endRaw && endRaw !== "至今")
				endDate = boundary(endRaw, true, asOf, true);
		} catch (error) {
			throw new Error(`第 ${i + 1} 段教育：${(error as Error).message}`);
		}
		if (startDate && endDate && endDate < startDate)
			throw new Error(`第 ${i + 1} 段教育：结束日期早于开始日期`);
		const graduationYear =
			item.graduationYear ?? (endRaw ? yearFromPeriod(endRaw) : null);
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
