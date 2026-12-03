import { MailIcon, MessageCircleIcon, PhoneIcon } from "lucide-react";
import type { ResumeSource } from "#/server/resume-files";
import { CopyButton } from "./ui/copy-button";
import { Icon } from "./ui/icon";

type Contacts = ResumeSource["contacts"];

/** 联系方式的顺序：手机号、邮箱、微信。同一个值只写一次。 */
const FIELDS = [
	{ icon: PhoneIcon, key: "phone", label: "手机号" },
	{ icon: MailIcon, key: "email", label: "邮箱" },
	{ icon: MessageCircleIcon, key: "wechat", label: "微信" },
] as const;

function contactLines(contacts: Contacts) {
	const seen = new Set<string>();
	return FIELDS.flatMap((field) => {
		const value = contacts[field.key]?.trim();
		if (!value || seen.has(value)) return [];
		seen.add(value);
		return [{ ...field, value }];
	});
}

export function hasContacts(contacts: Contacts | undefined) {
	return Boolean(contacts && contactLines(contacts).length);
}

/** 一行一种联系方式，后面一枚复制钮：复制成功只换图标，不弹提示，宽度不变。 */
export function PersonContacts({ contacts }: { contacts: Contacts }) {
	return (
		<ul className="flex min-w-0 flex-col">
			{contactLines(contacts).map(({ icon, key, label, value }) => (
				<li className="flex min-w-0 items-center gap-1.5" key={key}>
					<Icon
						aria-label={label}
						className="shrink-0 text-fg-tertiary"
						icon={icon}
						size="small"
					/>
					<span className="min-w-0 truncate tabular-nums">{value}</span>
					<CopyButton content={value} size="small" title={`复制${label}`} />
				</li>
			))}
		</ul>
	);
}
