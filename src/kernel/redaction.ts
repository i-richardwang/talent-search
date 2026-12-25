import { type Contacts, maskContactText } from "./contact";
import { escapeRegExp } from "./text";

export type BlindIdentity = {
	names: readonly string[];
	empId?: string | null;
	personId: string;
	contacts?: readonly Partial<Contacts>[];
};

/** 首尾是英文或数字的登记值按整词匹配，工号 1024 不会连带遮掉正文里的 10245。 */
export function exactValue(value: string): string {
	const lead = /^[a-z0-9]/i.test(value) ? "(?<![a-z0-9])" : "";
	const tail = /[a-z0-9]$/i.test(value) ? "(?![a-z0-9])" : "";
	return `${lead}${escapeRegExp(value)}${tail}`;
}

/** 全角写法先按原文遮，规范化后仍有残留时再按规范化后的文本遮；没有残留就保留原文的写法。 */
function maskIdentity(text: string, identity: RegExp): string {
	const masked = text.replace(identity, "***");
	const normalized = masked.normalize("NFKC");
	const again = normalized.replace(identity, "***");
	return again === normalized ? masked : again;
}

/** 送往不可见人名的模型或外部解析方之前，按登记值遮掉本人的姓名、工号、人员编号与联系方式。 */
export function blindRedactor({
	names,
	empId,
	personId,
	contacts = [],
}: BlindIdentity): (text: string) => string {
	const registered = [...names, empId ?? "", personId]
		.flatMap((value) => [value.trim(), value.normalize("NFKC").trim()])
		.filter((value) => value.length >= 2);
	const withheld = [...new Set(registered)]
		.sort((a, b) => b.length - a.length)
		.map(exactValue);
	const identity =
		withheld.length > 0 ? new RegExp(withheld.join("|"), "gi") : null;
	return (text) => {
		let redacted = identity ? maskIdentity(text, identity) : text;
		for (const own of contacts) redacted = maskContactText(redacted, own);
		return maskContactText(redacted);
	};
}
