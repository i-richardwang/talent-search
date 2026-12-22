import { createHash } from "node:crypto";

const SEPARATOR = "\x1f";
const epochDay = (date: string) =>
	String(Date.parse(`${date}T00:00:00Z`) / 86_400_000);

type KeyedExperience = {
	personId: string;
	experienceType: string;
	company: string;
	title: string;
	description: string;
	startDate: string;
	endDate: string | null;
};

/**
 * 与 experience.content_key 的生成表达式逐字节一致，写入前就能知道一段经历在库里的内容键。
 * 只覆盖外部资料写入的经历：这类经历没有部门、岗位序列、职级与公司画像，对应位置恒为空。
 */
export function experienceContentKey(e: KeyedExperience) {
	const fields = [
		e.personId,
		"external",
		"false",
		epochDay(e.startDate),
		e.endDate === null ? "" : epochDay(e.endDate),
		e.company,
		"",
		"",
		"",
		e.title,
		"",
		"",
		"",
		"",
		e.description,
	];
	const typed = e.experienceType === "work" ? "" : SEPARATOR + e.experienceType;
	return createHash("md5")
		.update(fields.join(SEPARATOR) + typed, "utf8")
		.digest("hex");
}
