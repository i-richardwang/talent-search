import {
	type NamedVerification,
	namedVerifications,
	PersonVerdict,
	VerificationDetail,
} from "#/components/search-verification";
import { Button } from "#/components/ui/button";
import { Popover } from "#/components/ui/popover";
import { ProgressTag } from "#/components/ui/progress-tag";
import { dots } from "#/kernel/format";
import { placeOf } from "#/kernel/search/result";
import {
	type PersonVerification,
	personBadge,
} from "#/kernel/search/verification";
import type { ClaimLine } from "../-lib/claim-lines";
import { tenureOf } from "../-lib/evidence";
import { EvidenceLine, MissedClaims } from "./evidence";

export function ClaimEvidence({
	lines,
	details = [],
}: {
	lines: ClaimLine[];
	details?: NamedVerification[];
}) {
	const checked = new Map(details.map((c) => [c.conditionId, c]));
	const additional = details.filter(
		(c) => !lines.some((l) => l.claim.id === c.conditionId && l.found),
	);
	const missed = lines
		.filter((l) => !l.found && !checked.has(l.claim.id))
		.map((l) => l.claim.label);
	return (
		<div className="flex flex-col gap-1">
			{lines.map(
				({ claim, found }) =>
					found && (
						<EvidenceLine
							verification={checked.get(claim.id)}
							basis={found.basis}
							boost={claim.mode === "boost"}
							evidence={found.evidence}
							key={claim.id}
							name={claim.label}
						/>
					),
			)}
			{additional.map((c) => (
				<VerificationDetail key={c.conditionId} claim={c} />
			))}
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
	verification,
	labels,
	busy,
	onReverify,
}: {
	name: string;
	lines: ClaimLine[];
	verification?: PersonVerification;
	labels?: ReadonlyMap<string, string>;
	busy?: boolean;
	/** 已有结论的人可以要求重新核验；不传则不提供这个操作。 */
	onReverify?: () => void;
}) {
	const details = namedVerifications(verification?.claims ?? [], labels);
	const badge = verification && personBadge(verification);
	// 没有结论可挂的人与不需要核验的搜索一样只报命中几条；读过判不符的不算命中。
	const verdict = verification && (badge?.verdict || badge?.doubted) && (
		<PersonVerdict verification={verification} busy={busy} />
	);
	const refuted = new Set(
		details.filter((c) => c.status === "unfit").map((c) => c.conditionId),
	);
	const met = lines.filter((l) => l.found && !refuted.has(l.claim.id)).length;
	if (lines.length === 0 && details.length === 0) return verdict || null;
	return (
		<Popover
			content={
				<div className="max-h-[60dvh] w-(--container-detail) max-w-full overflow-y-auto">
					<ClaimEvidence lines={lines} details={details} />
					{onReverify && (
						<div className="mt-2 flex justify-end">
							<Button onClick={onReverify} size="small" type="text">
								重新核验
							</Button>
						</div>
					)}
					{busy && verification?.status !== "pending" && (
						<p className="mt-2 text-right text-fg-tertiary text-xs">
							正在重新核验…
						</p>
					)}
				</div>
			}
			placement="bottomRight"
			popupProps={{ "aria-label": `${name}的匹配依据` }}
			trigger="click"
		>
			{verdict ? (
				<button
					type="button"
					className="flex cursor-pointer items-center gap-1 rounded-sm"
					aria-label={`查看${name}的匹配依据`}
				>
					{verdict}
				</button>
			) : (
				<ProgressTag
					aria-label={`命中 ${met} 条，共 ${lines.length} 条，查看${name}的匹配依据`}
					total={lines.length}
					value={met}
				/>
			)}
		</Popover>
	);
}

/** 名单行下的一句话只解释这个人的结论：不符时说踩了哪条，排除项拿不准时先说它，其余说凭什么符合。 */
export function ClaimExcerpt({
	verification,
}: {
	verification: PersonVerification;
}) {
	const { claims, status } = verification;
	const doubts = claims.filter(
		(c) =>
			c.mode === "exclude" &&
			c.status === "borderline" &&
			(c.quote || c.reason),
	);
	const relevant =
		status === "unfit"
			? claims.filter((c) =>
					c.mode === "exclude"
						? c.status === "fit"
						: c.mode === "must" && c.status === "unfit",
				)
			: doubts.length > 0
				? doubts
				: claims.filter(
						(c) =>
							c.mode !== "exclude" &&
							(c.status === "fit" || c.status === "borderline"),
					);
	const selected =
		relevant.find((c) => c.status === "fit" && c.quote) ??
		relevant.find((c) => c.quote) ??
		relevant.find((c) => c.reason);
	const excerpt = selected?.quote ?? selected?.reason;
	if (!excerpt) return null;
	return (
		<p className="mt-1 truncate border-border-secondary border-l-2 pl-2 text-fg-tertiary text-xs">
			{selected?.mode === "exclude" && "排除项 · "}
			{excerpt}
		</p>
	);
}
