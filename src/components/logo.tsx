import { cn } from "#/kernel/utils";

/**
 * 标志图形，画在 64×64 的圆角底板上：一面放大镜，镜片里是一个人。
 * 标签页、主屏与安装图标都由 `scripts/icons/` 按它生成到 `public/`，改动后运行 `bun run icons`。
 */
export const LOGO = {
	size: 64,
	radius: 15,
	/** 人像的头和肩，实心；肩的下沿藏在镜片线条底下。 */
	figure:
		"M28 17.8a4.8 4.8 0 1 1 0 9.6a4.8 4.8 0 1 1 0-9.6ZM17.22 41.79A10.78 9.6 0 0 1 38.78 41.79A17.5 17.5 0 0 1 17.22 41.79Z",
	lens: { d: "M28 10.5a17.5 17.5 0 1 1 0 35a17.5 17.5 0 1 1 0-35Z", width: 4 },
	handle: { d: "M42 42 53.5 53.5", width: 4.8 },
} as const;

export function Logo({ className }: { className?: string }) {
	return (
		<svg
			aria-hidden="true"
			className={cn("shrink-0", className)}
			viewBox={`0 0 ${LOGO.size} ${LOGO.size}`}
		>
			<rect
				className="fill-primary"
				height={LOGO.size}
				rx={LOGO.radius}
				width={LOGO.size}
			/>
			<path className="fill-canvas" d={LOGO.figure} />
			<g className="fill-none stroke-canvas" strokeLinecap="round">
				<path d={LOGO.lens.d} strokeWidth={LOGO.lens.width} />
				<path d={LOGO.handle.d} strokeWidth={LOGO.handle.width} />
			</g>
		</svg>
	);
}

/** 助手欢迎区与会话徽标：复用品牌图形，避免全站过度使用通用星星图标。 */
export function AssistantMark({
	size = "md",
	className,
}: {
	size?: "sm" | "md" | "lg";
	className?: string;
}) {
	const box =
		size === "sm"
			? "size-5 rounded-sm p-0.5"
			: size === "lg"
				? "size-12 rounded-lg p-1.5"
				: "size-9 rounded-md p-1";
	return (
		<span
			aria-hidden="true"
			className={cn(
				"inline-flex shrink-0 items-center justify-center border border-border-secondary bg-fill-tertiary shadow-(--elevation-sm)",
				box,
				className,
			)}
		>
			<Logo className="size-full" />
		</span>
	);
}
