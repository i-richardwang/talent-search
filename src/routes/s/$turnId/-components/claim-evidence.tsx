import { placeOf } from "#/capabilities/search/result";
import { Popover } from "#/components/ui/popover";
import { ProgressTag } from "#/components/ui/progress-tag";
import { dots } from "#/kernel/format";
import type { ClaimLine } from "../-lib/claim-lines";
import { tenureOf } from "../-lib/evidence";
import { EvidenceLine, MissedClaims } from "./evidence";

export function ClaimEvidence({ lines }: { lines: ClaimLine[] }) {
	const missed = lines.filter((l) => !l.found).map((l) => l.claim.label);
	return (
		<div className="flex flex-col gap-1">
			{lines.map(
				({ claim, found }) =>
					found && (
						<EvidenceLine
							basis={found.basis}
							boost={claim.mode === "boost"}
							evidence={found.evidence}
							key={claim.id}
							name={claim.label}
						/>
					),
			)}
			<MissedClaims names={missed} />
		</div>
	);
}

export function ClaimRow({
	lines,
	shown,
}: {
	lines: ClaimLine[];
	shown?: { place: string; title: string };
}) {
	const found = lines.find((l) => l.found)?.found;
	return (
		<p className="mt-1 flex h-(--text-xs--line-height) min-w-0 items-baseline whitespace-pre text-fg-secondary text-xs">
			{found && <RowEvidence found={found} shown={shown} />}
		</p>
	);
}

function RowEvidence({
	found,
	shown,
}: {
	found: NonNullable<ClaimLine["found"]>;
	shown?: { place: string; title: string };
}) {
	const { evidence: segment, basis } = found;
	const { segments } = basis;
	const current = segment.kind === "internal" && segment.endDate === null;
	const repeated =
		!current &&
		shown !== undefined &&
		placeOf(segment) === shown.place &&
		segment.title === shown.title;
	const tenure = tenureOf(segment, basis);
	const span =
		current && segments === 1
			? tenure.duration
			: `${tenure.label} ${tenure.duration}`;
	const place =
		current || (repeated && segment.endDate === null)
			? "现任岗位"
			: repeated
				? "最近岗位"
				: dots(placeOf(segment), segment.title);
	return (
		<>
			<span className="truncate">
				{place}
				{segments > 1 && (
					<span className="text-fg-tertiary"> 等 {segments} 段</span>
				)}
			</span>
			<span className="shrink-0 text-fg-tertiary tabular-nums">
				{` · ${span}`}
			</span>
		</>
	);
}

export function ClaimProgress({
	name,
	lines,
}: {
	name: string;
	lines: ClaimLine[];
}) {
	const met = lines.filter((l) => l.found).length;
	return (
		<Popover
			content={
				<div className="w-(--container-detail) max-w-full">
					<ClaimEvidence lines={lines} />
				</div>
			}
			placement="bottomRight"
			popupProps={{ "aria-label": `${name}的匹配依据` }}
			trigger="click"
		>
			<ProgressTag
				aria-label={`命中 ${met} 条，共 ${lines.length} 条，查看${name}的匹配依据`}
				total={lines.length}
				value={met}
			/>
		</Popover>
	);
}
