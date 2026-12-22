import { createHash } from "node:crypto";
import { contactEmail, contactPhone } from "#/kernel/contact";

/** 占位文字与格式不成立的值不产生身份键，避免「无」「暂无」把不相干的人并成同一个。 */
export function contactKeys(contacts: { phone: string; email: string }) {
	const valid = {
		phone: contactPhone(contacts.phone),
		email: contactEmail(contacts.email),
	};
	return Object.entries(valid).flatMap(([kind, value]) =>
		value
			? [{ kind, value: createHash("sha256").update(value).digest("hex") }]
			: [],
	);
}
