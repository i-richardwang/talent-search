import type { CSSProperties, ReactNode } from "react";
import { cn } from "#/kernel/utils";

export type DescriptionsSize = "small" | "middle";

export function Descriptions({
	size = "middle",
	labelWidth,
	className,
	children,
}: {
	size?: DescriptionsSize;
	labelWidth?: number;
	className?: string;
	children: ReactNode;
}) {
	return (
		<dl
			className={cn("ui-descriptions", `ui-descriptions-${size}`, className)}
			style={
				labelWidth === undefined
					? undefined
					: ({
							"--ui-descriptions-label-width": `${labelWidth}px`,
						} as CSSProperties)
			}
		>
			{children}
		</dl>
	);
}

export function DescriptionsItem({
	label,
	children,
}: {
	label: ReactNode;
	children: ReactNode;
}) {
	return (
		<>
			<dt className="ui-descriptions-label">{label}</dt>
			<dd className="ui-descriptions-value">{children}</dd>
		</>
	);
}
