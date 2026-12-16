import type { LucideIcon } from "lucide-react";
import type { ComponentProps } from "react";
import { cn } from "#/kernel/utils";

/** 数字像素与 `{ size }` 仅限组件库内部使用，产品代码仅传预设档名或不传（见 `tests/icon-size.test.ts`）。 */
type IconSize = "small" | "middle" | "large" | number | { size: string };

export interface IconProps
	extends Omit<ComponentProps<"span">, "children" | "ref"> {
	icon: LucideIcon;
	size?: IconSize;
	spin?: boolean;
}

export const ICON_PRESET = { large: 24, middle: 20, small: 14 } as const;

function calcSize(size: IconSize | undefined): number | string {
	if (size === undefined) return "1em";
	if (typeof size === "number") return size;
	if (typeof size === "string") return ICON_PRESET[size];
	return size.size;
}

export function Icon({
	icon: Svg,
	size: iconSize,
	className,
	spin,
	...props
}: IconProps) {
	const size = calcSize(iconSize);
	return (
		<span
			className={cn("ui-icon", spin && "ui-icon-spin", className)}
			role="img"
			{...props}
		>
			<Svg height={size} size={size} width={size} />
		</span>
	);
}
