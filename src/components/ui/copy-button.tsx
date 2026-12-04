"use client";

import { Check, Copy } from "lucide-react";
import { useEffect, useState } from "react";
import { ActionIcon, type ActionIconProps } from "#/components/ui/action-icon";
import { copyText } from "#/components/ui/copy-text";
import { toast } from "#/components/ui/toast";

const COPIED_MS = 2000;

interface CopyButtonProps extends Omit<ActionIconProps, "content"> {
	content: string | (() => string);
}

export function CopyButton({
	active,
	className,
	content,
	icon,
	onClick,
	title = "复制",
	...props
}: CopyButtonProps) {
	const [copied, setCopied] = useState(false);

	useEffect(() => {
		if (!copied) return;
		const timer = window.setTimeout(() => setCopied(false), COPIED_MS);
		return () => window.clearTimeout(timer);
	}, [copied]);

	return (
		<ActionIcon
			title={title}
			{...props}
			active={active || copied}
			className={className}
			icon={copied ? Check : (icon ?? Copy)}
			onClick={(event) => {
				void (async () => {
					try {
						await copyText(typeof content === "function" ? content() : content);
					} catch {
						toast.error("复制失败，请选中文字后手动复制");
						return;
					}
					setCopied(true);
					onClick?.(event);
				})();
			}}
		/>
	);
}

// 供 native-button.ts 识别为原生 <button> 触发器。
CopyButton.displayName = "CopyButton";
