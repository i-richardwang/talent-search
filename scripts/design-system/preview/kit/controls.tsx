import type { ReactNode } from "react";
import { cn } from "#/kernel/utils";

export function Controls({
	children,
	className,
}: {
	children: ReactNode;
	className?: string;
}) {
	return (
		<div
			className={cn(
				"flex flex-wrap items-end gap-x-4 gap-y-3 text-fg-secondary text-xs",
				className,
			)}
		>
			{children}
		</div>
	);
}

export function Control({
	children,
	className,
	htmlFor,
	label,
}: {
	children: ReactNode;
	className?: string;
	htmlFor?: string;
	label?: string;
}) {
	if (!label)
		return (
			<div
				className={cn("flex h-(--input-height-middle) items-center", className)}
			>
				{children}
			</div>
		);
	if (htmlFor)
		return (
			<div className={cn("flex flex-col gap-1.5", className)}>
				<label htmlFor={htmlFor}>{label}</label>
				{children}
			</div>
		);
	return (
		<fieldset className={cn("flex min-w-0 flex-col", className)}>
			<legend className="mb-1.5">{label}</legend>
			{children}
		</fieldset>
	);
}
