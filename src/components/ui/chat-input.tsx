import {
	ChevronDownIcon,
	LoaderCircleIcon,
	type LucideIcon,
} from "lucide-react";
import type { ComponentProps, ReactNode } from "react";
import { cn } from "#/kernel/utils";
import { Icon } from "./icon";

export function ChatInput({
	size = "middle",
	className,
	...props
}: ComponentProps<"div"> & { size?: "compact" | "middle" | "large" }) {
	return (
		<div
			className={cn(
				"ui-chat-input",
				size === "compact" && "ui-chat-input-compact",
				size === "large" && "ui-chat-input-large",
				className,
			)}
			{...props}
		/>
	);
}

export function ChatInputHeader({
	className,
	...props
}: ComponentProps<"div">) {
	return <div className={cn("ui-chat-input-header", className)} {...props} />;
}

/** 使用空格原生 placeholder 配合 CSS :placeholder-shown 控制自定义占位层（支持附加 hint），无障碍文本走 aria-placeholder。 */
export function ChatInputArea({
	placeholder,
	hint,
	className,
	...props
}: Omit<ComponentProps<"textarea">, "placeholder"> & {
	placeholder: string;
	hint?: ReactNode;
}) {
	return (
		<div className="ui-chat-input-area">
			<textarea
				aria-placeholder={placeholder}
				className={cn("ui-chat-input-textarea", className)}
				placeholder=" "
				{...props}
			/>
			<ChatInputPlaceholder hint={hint}>{placeholder}</ChatInputPlaceholder>
		</div>
	);
}

export function ChatInputPlaceholder({
	hint,
	children,
}: {
	hint?: ReactNode;
	children: ReactNode;
}) {
	return (
		<div aria-hidden="true" className="ui-chat-input-placeholder">
			<span>{children}</span>
			{hint}
		</div>
	);
}

export function ChatInputBody({ className, ...props }: ComponentProps<"div">) {
	return <div className={cn("ui-chat-input-body", className)} {...props} />;
}

export function ChatInputBar({
	left,
	right,
}: {
	left?: ReactNode;
	right: ReactNode;
}) {
	return (
		<div className="ui-chat-input-bar">
			{left && <div className="ui-chat-input-bar-left">{left}</div>}
			<div className="ui-chat-input-bar-right">{right}</div>
		</div>
	);
}

export function ChatInputAction({
	icon,
	chevron,
	variant = "value",
	children,
	className,
	type = "button",
	...props
}: ComponentProps<"button"> & {
	icon?: LucideIcon;
	chevron?: boolean;
	variant?: "value" | "mode";
}) {
	return (
		<button
			className={cn(
				"ui-chat-input-action",
				variant === "mode" && "ui-chat-input-action-mode",
				className,
			)}
			type={type}
			{...props}
		>
			{icon && <Icon icon={icon} size={variant === "mode" ? 14 : 12} />}
			<span className="ui-chat-input-action-label">{children}</span>
			{chevron && <Icon icon={ChevronDownIcon} size={12} />}
		</button>
	);
}
ChatInputAction.displayName = "ChatInputAction";

/** 给出 onStop 时，生成中的发送键变成停止键。 */
export function ChatInputSend({
	loading,
	onStop,
	disabled,
	className,
	type = "submit",
	...props
}: Omit<ComponentProps<"button">, "children"> & {
	loading?: boolean;
	onStop?: () => void;
}) {
	if (loading && onStop)
		return (
			<button
				aria-label="停止"
				className={cn("ui-chat-input-send", className)}
				onClick={onStop}
				title="停止"
				type="button"
			>
				<StopGlyph />
			</button>
		);
	return (
		<button
			aria-busy={loading || undefined}
			className={cn("ui-chat-input-send", className)}
			disabled={disabled || loading}
			type={type}
			{...props}
		>
			{loading ? (
				<Icon icon={LoaderCircleIcon} size={14} spin />
			) : (
				<SendGlyph />
			)}
		</button>
	);
}

function StopGlyph() {
	return (
		<svg
			aria-hidden="true"
			fill="currentColor"
			height="1em"
			viewBox="0 0 14 14"
			width="1em"
		>
			<rect height="8" rx="1.5" width="8" x="3" y="3" />
		</svg>
	);
}

function SendGlyph() {
	return (
		<svg
			aria-hidden="true"
			fill="currentColor"
			fillRule="evenodd"
			height="1em"
			viewBox="0 0 14 14"
			width="1em"
		>
			<path d="M.743 3.773c-.818-.555-.422-1.834.567-1.828l11.496.074a1 1 0 01.837 1.538l-6.189 9.689c-.532.833-1.822.47-1.842-.518L5.525 8.51a1 1 0 01.522-.9l1.263-.686a.808.808 0 00-.772-1.42l-1.263.686a1 1 0 01-1.039-.051L.743 3.773z" />
		</svg>
	);
}
