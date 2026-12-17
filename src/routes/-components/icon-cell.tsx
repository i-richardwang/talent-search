import type { LucideIcon } from "lucide-react";
import { Block } from "#/components/ui/block";
import { Icon } from "#/components/ui/icon";
import { cn } from "#/kernel/utils";

export function IconCell({
	icon,
	className,
	spin = false,
}: {
	icon: LucideIcon;
	className: string;
	spin?: boolean;
}) {
	return (
		<Block
			align="center"
			className="shrink-0"
			height={24}
			horizontal
			justify="center"
			variant="outlined"
			width={24}
		>
			<Icon
				aria-hidden="true"
				className={cn("text-xs", className)}
				icon={icon}
				spin={spin}
			/>
		</Block>
	);
}
