import BoringAvatar from "boring-avatars";
import type { CSSProperties } from "react";
import { cn } from "#/kernel/utils";

// boring-avatars 将配色直接写入 SVG 属性，无法读取 CSS 变量，且深浅主题下保持一致。
const COLORS = ["#383838", "#7858f9", "#f8f7bf", "#ffdd1f", "#f88c13"];

export function Avatar({
	seed,
	size,
	className,
}: {
	seed: string;
	size: number;
	className?: string;
}) {
	return (
		<span
			aria-hidden="true"
			className={cn("ui-avatar", className)}
			style={{ "--avatar-size": `${size}px` } as CSSProperties}
		>
			<BoringAvatar
				colors={COLORS}
				name={seed}
				size="100%"
				square
				variant="pixel"
			/>
		</span>
	);
}
