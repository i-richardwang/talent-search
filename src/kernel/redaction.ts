import { type Contacts, maskContactText } from "./contact";
import { escapeRegExp } from "./text";

export type BlindIdentity = {
	names: readonly string[];
	empId?: string | null;
	personId: string;
	contacts?: readonly Partial<Contacts>[];
};

/** 首尾是英文或数字的登记值按整词匹配，工号 1024 不会连带遮掉正文里的 10245。 */
function exactValue(value: string): string {
	const lead = /^[a-z0-9]/i.test(value) ? "(?<![a-z0-9])" : "";
	const tail = /[a-z0-9]$/i.test(value) ? "(?![a-z0-9])" : "";
	return `${lead}${escapeRegExp(value)}${tail}`;
}

/** 送往不可见人名的模型或外部解析方之前，按登记值遮掉本人的姓名、工号、人员编号与联系方式。 */
export function blindRedactor({
	names,
	empId,
	personId,
	contacts = [],
}: BlindIdentity): (text: string) => string {
	const withheld = [...names, empId ?? "", personId]
		.map((value) => value.trim())
		.filter((value) => value.length >= 2)
		.sort((a, b) => b.length - a.length)
		.map(exactValue);
	const identity =
		withheld.length > 0 ? new RegExp(withheld.join("|"), "gi") : null;
	return (text) => {
		let redacted = identity ? text.replace(identity, "***") : text;
		for (const registered of contacts)
			redacted = maskContactText(redacted, registered);
		return maskContactText(redacted);
	};
}
