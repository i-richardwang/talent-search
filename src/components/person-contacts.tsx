import { MailIcon, MessageCircleIcon, PhoneIcon } from "lucide-react";
import type { ResumeSource } from "#/capabilities/pool/resume-files";
import { CopyButton } from "./ui/copy-button";
import { Icon } from "./ui/icon";

type Contacts = ResumeSource["contacts"];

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

/** 每种联系方式取可见资料里最新一份写了的；来源已按采集时间从新到旧排好。 */
export function visibleContacts(sources: readonly ResumeSource[]): Contacts {
	const pick = (key: (typeof FIELDS)[number]["key"]) =>
		sources.map((s) => s.contacts[key]?.trim()).find(Boolean) ?? "";
	return { phone: pick("phone"), email: pick("email"), wechat: pick("wechat") };
}

export function hasContacts(contacts: Contacts | undefined) {
	return Boolean(contacts && contactLines(contacts).length);
}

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
