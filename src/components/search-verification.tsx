import { Tag } from "#/components/ui/tag";
import type {
	Assessment,
	ClaimVerification,
	PersonVerification,
} from "#/kernel/search/verification";

const LABELS: Record<Assessment, string> = {
	fit: "符合",
	borderline: "边界待看",
	unfit: "不符",
	pending: "待核验",
};

export function VerificationBadge({
	status,
	score,
	busy = false,
}: {
	status: Assessment;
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

/** 已经得出结论的人才谈得上重新核验。 */
export function canRecheck({ status }: PersonVerification) {
	return status !== "pending" && status !== "neutral";
}

export type NamedVerification = ClaimVerification & {
	status: Assessment;
	label: string;
};

/** 没有命中任何经历的条件无结论可讲，不进依据明细。 */
export function namedVerifications(
	claims: readonly ClaimVerification[],
	labels?: ReadonlyMap<string, string>,
): NamedVerification[] {
	return claims.flatMap((c) =>
		c.status === "absent"
			? []
			: [
					{
						...c,
						status: c.status,
						label: labels?.get(c.conditionId) ?? "经历要求",
					},
				],
	);
}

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
