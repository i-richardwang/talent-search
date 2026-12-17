"use client";

import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import type { LucideIcon } from "lucide-react";
import {
	isValidElement,
	type MouseEvent,
	type ReactElement,
	useEffect,
	useRef,
	useState,
} from "react";
import { Icon } from "#/components/ui/icon";
import { cn } from "#/kernel/utils";

// 延迟显示加载态，避免剪贴板复制等瞬时异步操作闪烁。
const WAITING_SHOW_MS = 150;

type ButtonType = "default" | "primary" | "fill" | "text" | "text-secondary";
type ButtonSize = "small" | "middle" | "large";
type ButtonOutdent = boolean | "start" | "end";

export interface ButtonProps
	extends Omit<useRender.ComponentProps<"button">, "type" | "onClick"> {
	block?: boolean;
	/** 仅在 type="primary" 时生效。 */
	danger?: boolean;
	htmlType?: "button" | "submit" | "reset";
	icon?: LucideIcon | ReactElement;
	loading?: boolean;
	onClick?: (event: MouseEvent<HTMLButtonElement>) => unknown;
	/** 仅在 type="text" 时生效，用负外边距抵消水平内边距以对齐相邻文本。 */
	outdent?: ButtonOutdent;
	size?: ButtonSize;
	type?: ButtonType;
}

const SIZE = {
	large: "ui-button-size-large",
	small: "ui-button-size-small",
	middle: "ui-button-size-middle",
} as const;

const ICON_ONLY = {
	large: "ui-button-icon-only-large",
	small: "ui-button-icon-only-small",
	middle: "ui-button-icon-only-middle",
} as const;

const VARIANT = {
	default: "ui-button-variant-default",
	fill: "ui-button-variant-fill",
	primary: "ui-button-variant-primary",
	text: "ui-button-variant-text",
	"text-secondary": "ui-button-variant-text ui-button-variant-text-secondary",
} as const;

export function Button({
	block,
	children,
	className,
	danger,
	disabled,
	htmlType = "button",
	icon,
	loading: loadingProp,
	onClick,
	outdent,
	ref,
	render,
	size = "middle",
	type = "default",
	...props
}: ButtonProps) {
	const [waiting, setWaiting] = useState(false);
	const pending = useRef(false);
	const waitTimer = useRef<number | undefined>(undefined);
	const loading = Boolean(loadingProp || waiting);
	const interactionDisabled = Boolean(disabled || loading);

	useEffect(
		() => () => {
			if (waitTimer.current !== undefined) {
				window.clearTimeout(waitTimer.current);
			}
		},
		[],
	);

	const hasChildren =
		children !== undefined &&
		children !== null &&
		children !== false &&
		children !== "";
	const iconOnly = !hasChildren && Boolean(loading || icon);
	const outdentClass =
		type === "text" && outdent
			? outdent === "end"
				? "ui-button-outdent-end"
				: "ui-button-outdent-start"
			: undefined;

	const defaultProps = {
		className: cn(
			"ui-button",
			SIZE[size],
			danger && type === "primary" ? "ui-button-danger" : VARIANT[type],
			block && "ui-button-block",
			iconOnly && ICON_ONLY[size],
			outdentClass,
			className,
		),
		children: (
			<>
				{icon ? (
					<span className="ui-button-icon-box ui-button-icon-swap">
						<span
							aria-hidden={loading || undefined}
							className={cn(
								"ui-button-icon-box",
								loading && "ui-button-icon-hidden",
							)}
						>
							{isValidElement(icon) ? icon : <Icon icon={icon} size="small" />}
						</span>
						{loading && (
							<span
								aria-hidden="true"
								className="ui-spinner ui-button-icon-spinner"
							/>
						)}
					</span>
				) : (
					<span
						aria-hidden={!loading}
						className={cn(
							"ui-button-icon-box ui-button-spinner-slot",
							loading && "ui-button-spinner-slot-show",
						)}
					>
						<span className="ui-spinner" />
					</span>
				)}
				{children}
			</>
		),
		disabled: render ? undefined : disabled,
		onClick: (event: MouseEvent<HTMLButtonElement>) => {
			if (interactionDisabled || pending.current) {
				event.preventDefault();
				return;
			}
			const result = onClick?.(event);
			if (result instanceof Promise) {
				pending.current = true;
				waitTimer.current = window.setTimeout(() => {
					waitTimer.current = undefined;
					setWaiting(true);
				}, WAITING_SHOW_MS);
				void result.finally(() => {
					pending.current = false;
					if (waitTimer.current !== undefined) {
						window.clearTimeout(waitTimer.current);
						waitTimer.current = undefined;
					}
					setWaiting(false);
				});
			}
		},
		type: render ? undefined : htmlType,
	};

	return useRender({
		defaultTagName: "button",
		// aria-busy / aria-disabled 由组件内部状态决定，置于外部 props 之后避免被覆盖。
		props: mergeProps<"button">(defaultProps, props, {
			"aria-busy": loading || undefined,
			"aria-disabled": interactionDisabled || undefined,
		}),
		ref,
		render,
	});
}

// 供 native-button.ts 识别为原生 <button> 触发器。
Button.displayName = "Button";
