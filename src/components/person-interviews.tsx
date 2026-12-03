import { Block } from "#/components/ui/block";
import { Tag } from "#/components/ui/tag";
import { Text } from "#/components/ui/text";
import { dots } from "#/lib/format";
import type { InterviewEntry, InterviewRoundEntry } from "#/search/result";

function hasRoundEvaluation(round: InterviewRoundEntry): boolean {
	return Boolean(
		round.comment.trim() ||
			round.strengths.trim() ||
			round.weaknesses.trim() ||
			round.risks.trim() ||
			round.roundScore.trim() ||
			(round.dimensionScores &&
				Object.values(round.dimensionScores).some((v) => String(v).trim())),
	);
}

function dateRange(start: string | null, end: string | null): string {
	if (start && end) return start === end ? start : `${start} 至 ${end}`;
	return start ?? end ?? "";
}

/**
 * 历史面试：每次投递一张卡，最近的在上面，各轮的原始评语与维度分照登记的写。
 * 页签只在有记录时出现，这里不画空态。
 */
export function PersonInterviews({
	items,
}: {
	items: readonly InterviewEntry[];
}) {
	return (
		<section aria-label="面试记录" className="flex min-w-0 flex-col gap-3">
			{items.map((process) => (
				<InterviewProcessCard key={process.id} process={process} />
			))}
		</section>
	);
}

function InterviewProcessCard({ process }: { process: InterviewEntry }) {
	const seq = dots(process.jobSeqL1, process.jobSeqL2);
	const span = dateRange(process.appliedAt, process.endedAt);
	const hasEvaluation =
		process.overallScore.trim() || process.rounds.some(hasRoundEvaluation);

	return (
		<Block as="article" gap={12} padding={16} variant="outlined">
			<div className="flex flex-wrap items-start justify-between gap-2">
				<div className="flex min-w-0 flex-col gap-1">
					<div className="flex flex-wrap items-center gap-1.5">
						<Text weight="medium">{process.jobTitle || "历史招聘流程"}</Text>
						{process.targetLevel && (
							<Tag size="small">{process.targetLevel}</Tag>
						)}
						{process.recruitment && (
							<Tag size="small">{process.recruitment}</Tag>
						)}
					</div>
					{(seq || span) && (
						<div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-fg-secondary text-xs">
							{seq && <span>{seq}</span>}
							{span && <span className="tabular-nums">{span}</span>}
						</div>
					)}
				</div>
				<div className="flex shrink-0 flex-wrap items-center gap-1.5">
					{process.overallScore && (
						<Tag className="tabular-nums" size="small" variant="outlined">
							综合分 {process.overallScore}
						</Tag>
					)}
					{process.outcome && <Tag size="small">{process.outcome}</Tag>}
				</div>
			</div>

			{process.outcomeReason && (
				<Text size="xs" type="secondary">
					结论原因：{process.outcomeReason}
				</Text>
			)}

			{process.evaluationMissing && (
				<Block padding={12} variant="filled">
					<Text size="xs" type="tertiary">
						{hasEvaluation
							? "部分评价缺失"
							: "暂无历史面试评价（未采集或当时未面试）"}
					</Text>
				</Block>
			)}

			{process.rounds.length > 0 && (
				<div className="flex flex-col divide-y divide-border-secondary border-border-secondary border-t pt-3">
					{process.rounds.map((round) => (
						<InterviewRoundItem key={round.id} round={round} />
					))}
				</div>
			)}
		</Block>
	);
}

function InterviewRoundItem({ round }: { round: InterviewRoundEntry }) {
	const dimensions = round.dimensionScores
		? Object.entries(round.dimensionScores).filter(([, v]) => String(v).trim())
		: [];
	const title = round.roundName || `第 ${round.roundNo} 轮`;
	const notes = (
		[
			["优势", round.strengths],
			["不足", round.weaknesses],
			["风险点 / 待确认", round.risks],
		] as const
	).filter(([, text]) => text);

	return (
		<div className="flex flex-col gap-2 py-3 first:pt-0 last:pb-0">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<div className="flex min-w-0 flex-wrap items-center gap-2">
					<Text size="sm" weight="medium">
						{title}
					</Text>
					{round.interviewedAt && (
						<Text className="tabular-nums" size="xs" type="tertiary">
							{round.interviewedAt}
						</Text>
					)}
				</div>
				<div className="flex shrink-0 flex-wrap items-center gap-1.5">
					{round.roundScore && (
						<Tag className="tabular-nums" size="small" variant="outlined">
							{round.roundScore}
						</Tag>
					)}
					{round.result && <Tag size="small">{round.result}</Tag>}
				</div>
			</div>

			{dimensions.length > 0 && (
				<div className="flex flex-wrap items-center gap-1.5">
					{dimensions.map(([name, value]) => (
						<Tag className="tabular-nums" key={name} size="small">
							{name} {value}
						</Tag>
					))}
				</div>
			)}

			{round.comment && (
				<p className="read-cjk whitespace-pre-wrap text-fg text-sm" lang="zh">
					{round.comment}
				</p>
			)}

			{notes.length > 0 && (
				<div className="flex flex-col gap-1.5">
					{notes.map(([label, text]) => (
						<div className="flex flex-col gap-0.5" key={label}>
							<Text size="xs" type="secondary" weight="medium">
								{label}
							</Text>
							<p
								className="read-cjk whitespace-pre-wrap text-fg text-sm"
								lang="zh"
							>
								{text}
							</p>
						</div>
					))}
				</div>
			)}
		</div>
	);
}
