import { cn } from "#/lib/utils";

/**
 * 证据的颜色：名单上的证据行、人的详情里算数的经历段和职业轨迹条上的那一段都用它，
 * 一眼对得上是同一件事。
 */
export const EVIDENCE_FILL = "bg-fg-tertiary";

/** 证据行前的点：有证据是深一档的实心点，没有是浅色的点。 */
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
