import type { ReactNode } from "react";
import { NavHeader } from "#/components/ui/app-layout";
import { cn } from "#/kernel/utils";

export function PaneHeader({
	title,
	right,
	className,
}: {
	title: ReactNode;
	right?: ReactNode;
	className?: string;
}) {
	return (
		<NavHeader
			className={cn("border-b border-border-secondary", className)}
			left={
				<div className="ms-1.5 flex min-w-0 items-center gap-2">{title}</div>
			}
			right={right}
		/>
	);
}
