import type { ReactNode } from "react";
import { Block } from "#/components/ui/block";
import { cn } from "#/kernel/utils";

export function Stage({
	children,
	className,
	footer,
}: {
	children: ReactNode;
	className?: string;
	footer?: ReactNode;
}) {
	return (
		<Block className="overflow-hidden" gap={0} variant="outlined">
			<div
				className={cn(
					"flex min-h-48 flex-col items-center justify-center gap-6 overflow-x-auto p-7",
					className,
				)}
			>
				{children}
			</div>
			{footer && (
				<div className="flex flex-wrap justify-center gap-5 border-border-secondary border-t px-3.5 py-2.5 text-fg-tertiary text-xs tabular-nums">
					{footer}
				</div>
			)}
		</Block>
	);
}

export function Example({
	children,
	description,
	title,
}: {
	children: ReactNode;
	description?: string;
	title: string;
}) {
	return (
		<Block className="min-w-0" gap={0} padding={20} variant="outlined">
			<h3 className="font-medium text-sm">{title}</h3>
			{description && (
				<p className="mt-2 text-fg-secondary text-xs leading-5">
					{description}
				</p>
			)}
			<div className="mt-6 flex flex-wrap items-center gap-3 overflow-x-auto">
				{children}
			</div>
		</Block>
	);
}

export function ExampleGrid({ children }: { children: ReactNode }) {
	return (
		<div className="grid grid-cols-2 gap-3.5 max-md:grid-cols-1">
			{children}
		</div>
	);
}
