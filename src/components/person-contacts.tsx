import {
	CheckIcon,
	MailIcon,
	MessageCircleIcon,
	PhoneIcon,
} from "lucide-react";
import { useEffect, useState } from "react";
import type { ResumeSource } from "#/server/resume-files";
import { Button } from "./ui/button";
import { copyText } from "./ui/copy-text";
import { Icon } from "./ui/icon";
import { toast } from "./ui/toast";

const COPIED_MS = 1600;

export async function copyProfileValue(value: string, label: string) {
	try {
		await copyText(value);
		toast.success(`已复制${label}`);
		return true;
	} catch {
		toast.error(`未能复制${label}`);
		return false;
	}
}

export function PersonContacts({
	contacts,
}: {
	contacts: ResumeSource["contacts"];
}) {
	const [copied, setCopied] = useState<string | null>(null);
	useEffect(() => {
		if (!copied) return;
		const timer = window.setTimeout(() => setCopied(null), COPIED_MS);
		return () => window.clearTimeout(timer);
	}, [copied]);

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
				const isCopied = copied === label;
				return (
					<Button
						aria-label={`复制${label} ${text}`}
						className="min-w-0 max-w-full text-fg-secondary"
						icon={
							<Icon
								className={isCopied ? "text-success" : undefined}
								icon={isCopied ? CheckIcon : icon}
								size={14}
							/>
						}
						key={label}
						onClick={() => {
							void copyProfileValue(text, label).then((ok) => {
								if (ok) setCopied(label);
							});
						}}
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
