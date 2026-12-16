import { cn } from "#/kernel/utils";

export const EVIDENCE_FILL = "bg-fg-tertiary";

export function Dot({
	found,
	className,
}: {
	found: boolean;
	className?: string;
}) {
	return (
		<span
			aria-hidden="true"
			className={cn(
				"size-2 shrink-0 rounded-full",
				found ? EVIDENCE_FILL : "bg-border",
				className,
			)}
		/>
	);
}
