import type { ClaimBasis, Evidence } from "#/capabilities/search/result";
import { Dot } from "#/components/evidence-dot";
import {
	type NamedVerification,
	VerificationDetail,
} from "#/components/search-verification";
import { Text } from "#/components/ui/text";
import { cn } from "#/kernel/utils";
import { evidenceField, tenureOf } from "../-lib/evidence";

const LINE_GRID =
	"grid grid-cols-[auto_--spacing(24)_minmax(0,1fr)_auto] items-baseline gap-x-2.5 gap-y-0.5 text-xs";

export function EvidenceLine({
	name,
	boost,
	evidence,
	basis,
	verification,
}: {
	verification?: NamedVerification;
	name: string;
	boost: boolean;
	evidence: Evidence;
	basis: ClaimBasis;
}) {
	const head = (
		<span className="flex min-w-0 items-baseline gap-1.5">
			<Text className="min-w-0" ellipsis type="secondary">
				{name}
			</Text>
			{boost && (
				<Text className="shrink-0" size="xs" type="tertiary">
					加分
				</Text>
			)}
		</span>
	);

	const field = evidenceField(evidence);
	const tenure = tenureOf(evidence, basis);
	const ongoing = basis.endDate === null;

	return (
		<div className="@container flex flex-col gap-1 py-1">
			{verification && <VerificationDetail claim={verification} />}
			<div className={LINE_GRID}>
				<Dot className="translate-y-0.5" found />
				<span className="col-span-2 min-w-0 @xl:col-span-1">
					{verification ? "命中经历" : head}
				</span>
				<span className="col-span-3 col-start-2 row-start-2 flex min-w-0 items-baseline gap-1.5 @xl:col-span-1 @xl:col-start-3 @xl:row-start-1">
					{field.label ? (
						<span className="shrink-0 text-fg-tertiary">{field.label}</span>
					) : null}
					<Text className="min-w-0" ellipsis type="tertiary">
						{field.value ?? field.context}
						{field.value !== null && field.context && (
							<span className="ml-2 text-fg-quaternary">{field.context}</span>
						)}
					</Text>
				</span>
				<span
					className={cn(
						"col-start-4 row-start-1 whitespace-nowrap tabular-nums",
						ongoing ? "text-fg-secondary" : "text-fg-tertiary",
					)}
				>
					<span className="text-fg-tertiary">{tenure.label} </span>
					{tenure.duration}
				</span>
			</div>
		</div>
	);
}

export function MissedClaims({ names }: { names: string[] }) {
	if (names.length === 0) return null;
	return (
		<div className={`${LINE_GRID} text-fg-tertiary`}>
			<Dot className="translate-y-0.5" found={false} />
			<span>未命中</span>
			<Text className="col-span-2 min-w-0" ellipsis>
				{names.join("、")}
			</Text>
		</div>
	);
}
