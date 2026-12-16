"use client";

import {
	type ElementType,
	type HTMLAttributes,
	type Ref,
	useCallback,
	useEffect,
	useState,
} from "react";
import { Tooltip } from "#/components/ui/tooltip";
import { cn } from "#/kernel/utils";

type TextType = "secondary" | "tertiary" | "quaternary";

type TextSize = "xs" | "sm" | "lg" | "2xl";

type TextWeight = "medium" | "bold";

interface TextProps extends HTMLAttributes<HTMLElement> {
	as?: "span" | "p" | "div";
	code?: boolean;
	ellipsis?: boolean | { tooltip: true };
	ref?: Ref<HTMLElement>;
	shiny?: boolean;
	size?: TextSize;
	type?: TextType;
	weight?: TextWeight;
}

const TYPE = {
	quaternary: "ui-text-type-quaternary",
	secondary: "ui-text-type-secondary",
	tertiary: "ui-text-type-tertiary",
} as const;

const SIZE = {
	"2xl": "ui-text-size-2xl",
	lg: "ui-text-size-lg",
	sm: "ui-text-size-sm",
	xs: "ui-text-size-xs",
} as const;

const WEIGHT = {
	bold: "ui-text-weight-bold",
	medium: "ui-text-weight-medium",
} as const;

// 使用 state 而非 ref 保存 DOM 节点，确保 Tooltip 挂载/卸载导致元素重建时重新绑定 ResizeObserver。
function useTruncated(node: HTMLElement | null, content: unknown) {
	const [truncated, setTruncated] = useState(false);
	// biome-ignore lint/correctness/useExhaustiveDependencies: 内容换了盒子尺寸可能不变，ResizeObserver 不触发，要靠 content 触发重新测量
	useEffect(() => {
		if (!node) return;
		const measure = () => setTruncated(node.scrollWidth > node.clientWidth);
		measure();
		const observer = new ResizeObserver(measure);
		observer.observe(node);
		return () => observer.disconnect();
	}, [node, content]);
	return truncated;
}

export function Text({
	as = "span",
	children,
	className,
	code,
	ellipsis,
	ref,
	shiny,
	size,
	type,
	weight,
	...rest
}: TextProps) {
	const Element = as as ElementType;
	const tooltip = typeof ellipsis === "object";

	const [node, setNode] = useState<HTMLElement | null>(null);
	const measuredRef = useCallback(
		(element: HTMLElement | null) => {
			setNode(element);
			if (typeof ref === "function") return ref(element);
			if (ref) ref.current = element;
		},
		[ref],
	);
	const truncated = useTruncated(tooltip ? node : null, children);

	const content = (
		<Element
			{...rest}
			className={cn(
				"ui-text",
				shiny && "ui-text-shiny",
				type && TYPE[type],
				size && SIZE[size],
				weight && WEIGHT[weight],
				code && "ui-text-code",
				ellipsis && "ui-text-ellipsis",
				className,
			)}
			ref={tooltip ? measuredRef : ref}
		>
			{children}
		</Element>
	);

	if (!tooltip) return content;
	return <Tooltip title={truncated ? children : null}>{content}</Tooltip>;
}
