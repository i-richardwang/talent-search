import { MailIcon, MessageCircleIcon, PhoneIcon } from "lucide-react";
import type { ResumeSource } from "#/server/resume-files";
import { Button } from "./ui/button";
import { copyText } from "./ui/copy-text";
import { Icon } from "./ui/icon";
import { toast } from "./ui/toast";

export async function copyProfileValue(value: string, label: string) {
	try {
		await copyText(value);
		toast.success(`已复制${label}`);
	} catch {
		toast.error(`未能复制${label}`);
	}
}

export function PersonContacts({
	contacts,
}: {
	contacts: ResumeSource["contacts"];
}) {
	const fields = [
		{ icon: PhoneIcon, label: "手机号", value: contacts.phone },
		{ icon: MailIcon, label: "邮箱", value: contacts.email },
		{ icon: MessageCircleIcon, label: "微信", value: contacts.wechat },
	];
	const shown = new Set<string>();
	return (
		<div className="-ms-2 flex min-w-0 flex-wrap gap-x-1 gap-y-0.5">
			{fields.map(({ icon, label, value }) => {
				const text = value?.trim();
				if (!text || shown.has(text)) return null;
				shown.add(text);
				return (
					<Button
						aria-label={`复制${label} ${text}`}
						className="min-w-0 max-w-full text-fg-secondary"
						icon={<Icon icon={icon} size={14} />}
						key={label}
						onClick={() => copyProfileValue(text, label)}
						size="small"
						type="text"
					>
						<span className="truncate text-xs tabular-nums">{text}</span>
					</Button>
				);
			})}
		</div>
	);
}
