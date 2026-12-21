import { Tag } from "#/components/ui/tag";
import type {
	ClaimVerification,
	VerificationStatus,
} from "#/kernel/search/verification";

const LABELS = {
	fit: "符合",
	borderline: "边界待看",
	unfit: "不符",
	pending: "待核验",
} as const;

export function VerificationBadge({
	status,
	score,
	busy = false,
}: {
	status: VerificationStatus;
	score?: number | null;
	busy?: boolean;
}) {
	const checking = busy && status === "pending";
	return (
		<Tag
			size="small"
			color={
				status === "fit"
					? "success"
					: status === "borderline"
						? "warning"
						: undefined
			}
		>
			{checking ? "核验中…" : LABELS[status]}
			{score != null && (status === "fit" || status === "borderline")
				? ` · ${score}`
				: null}
		</Tag>
	);
}

export type NamedVerification = ClaimVerification & { label: string };

export function VerificationDetail({ claim }: { claim: NamedVerification }) {
	return (
		<div className="flex min-w-0 flex-col gap-1 text-xs">
			<div className="flex flex-wrap items-center gap-1.5">
				<span className="break-words font-medium">{claim.label}</span>
				{claim.mode !== "must" && (
					<span className="text-fg-tertiary">
						{claim.mode === "boost" ? "加分" : "排除"}
					</span>
				)}
				<VerificationBadge status={claim.status} score={claim.score} />
			</div>
			{claim.quote && (
				<blockquote className="break-words border-border-secondary border-l-2 pl-2 text-fg-secondary">
					{claim.quote}
				</blockquote>
			)}
			{claim.reason && (
				<p className="break-words text-fg-tertiary">{claim.reason}</p>
			)}
		</div>
	);
}
