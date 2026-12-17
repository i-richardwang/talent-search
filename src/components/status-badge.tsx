import {
	CircleAlertIcon,
	CircleCheckIcon,
	CircleDashedIcon,
	CircleXIcon,
	type LucideIcon,
} from "lucide-react";
import type { ReactNode } from "react";
import { Icon } from "#/components/ui/icon";
import { cn } from "#/kernel/utils";

export type StatusTone =
	| "success"
	| "running"
	| "interrupted"
	| "error"
	| "pending";

const STATUS: Record<
	Exclude<StatusTone, "running">,
	{ color: string; dot: string; icon: LucideIcon }
> = {
	error: { color: "text-error", dot: "bg-error", icon: CircleXIcon },
	interrupted: {
		color: "text-warning",
		dot: "bg-warning",
		icon: CircleAlertIcon,
	},
	pending: {
		color: "text-fg-quaternary",
		dot: "bg-fg-quaternary",
		icon: CircleDashedIcon,
	},
	success: { color: "text-success", dot: "bg-success", icon: CircleCheckIcon },
};

function RunningRing() {
	const ring = "color-mix(in srgb, currentColor 35%, transparent)";
	return (
		<svg
			aria-hidden="true"
			className="shrink-0 text-warning"
			fill="none"
			height="1em"
			viewBox="0 0 16 16"
			width="1em"
		>
			<circle cx="8" cy="8" r="6.5" stroke={ring} strokeWidth="1.5" />
			<path
				className="origin-center motion-safe:animate-spin"
				d="M14.5 8 A 6.5 6.5 0 0 1 8 14.5"
				stroke="currentColor"
				strokeLinecap="round"
				strokeWidth="1.5"
			/>
			<circle cx="8" cy="8" fill="currentColor" r="2.5" />
		</svg>
	);
}

export function StatusBadge({
	tone,
	children,
}: {
	tone: StatusTone;
	children: ReactNode;
}) {
	return (
		<span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap text-fg-secondary text-xs">
			{tone === "running" ? (
				<RunningRing />
			) : (
				<span
					aria-hidden="true"
					className={cn("size-1.5 shrink-0 rounded-full", STATUS[tone].dot)}
				/>
			)}
			{children}
		</span>
	);
}

export function StatusIcon({ tone }: { tone: StatusTone }) {
	if (tone === "running") return <RunningRing />;
	return (
		<Icon
			aria-hidden
			className={cn("shrink-0", STATUS[tone].color)}
			icon={STATUS[tone].icon}
		/>
	);
}
