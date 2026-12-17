import type { HTMLAttributes } from "react";
import { cn } from "#/kernel/utils";

type Length = number | string;

interface SkeletonProps
	extends Omit<HTMLAttributes<HTMLDivElement>, "children"> {
	height?: Length;
	width?: Length;
}

function SkeletonRoot({
	width = "100%",
	height = "1em",
	className,
	style,
	...rest
}: SkeletonProps) {
	return (
		<div
			className={cn("ui-skeleton", className)}
			style={{ height, width, ...style }}
			{...rest}
		/>
	);
}

type SkeletonTextSize = "xs" | "sm" | "base";

interface SkeletonTextProps {
	className?: string;
	rows?: number;
	size?: SkeletonTextSize;
	width?: Length;
}

// 块高取字号与行高的均值，上下各留 (行高 - 字号) / 4，合计恰好等于一行高度。
function rowMetrics(size: SkeletonTextSize) {
	const font = `var(--text-${size})`;
	const line = `var(--text-${size}--line-height)`;
	return {
		height: `round(calc((${font} + ${line}) / 2), 1px)`,
		margin: `round(calc((${line} - ${font}) / 4), 1px)`,
	};
}

function SkeletonText({
	className,
	rows = 1,
	size = "base",
	width,
}: SkeletonTextProps) {
	const { height, margin } = rowMetrics(size);
	const rowWidth = (index: number): Length =>
		width ?? (index === rows - 1 && rows > 1 ? "66%" : "100%");
	return (
		<div className={cn("ui-skeleton-text", className)}>
			{Array.from({ length: rows }).map((_, index) => (
				<SkeletonRoot
					height={height}
					// biome-ignore lint/suspicious/noArrayIndexKey: 行只按位置区分，没有别的身份
					key={index}
					style={{ marginBlock: margin }}
					width={rowWidth(index)}
				/>
			))}
		</div>
	);
}

interface SkeletonAvatarProps extends Omit<SkeletonProps, "height" | "width"> {
	size?: Length;
}

function SkeletonAvatar({
	className,
	size = 40,
	...rest
}: SkeletonAvatarProps) {
	return (
		<SkeletonRoot
			className={cn("ui-skeleton-avatar", className)}
			height={size}
			width={size}
			{...rest}
		/>
	);
}

export const Skeleton = Object.assign(SkeletonRoot, {
	Avatar: SkeletonAvatar,
	Text: SkeletonText,
});
