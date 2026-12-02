import { TriangleAlertIcon } from "lucide-react";
import { Block } from "#/components/ui/block";
import { Empty } from "#/components/ui/empty";
import { Icon } from "#/components/ui/icon";
import { Tag, type TagColor } from "#/components/ui/tag";
import { Text } from "#/components/ui/text";
import { dots } from "#/lib/format";
import type { InterviewEntry, InterviewRoundEntry } from "#/search/result";

/** 按流程或单轮结论映射语义色，未命中时回退到中性灰。 */
export function interviewOutcomeColor(
	outcome?: string | null,
): TagColor | undefined {
	const value = outcome?.trim();
	if (!value) return undefined;
	if (
		value.includes("未通过") ||
		value.includes("不通过") ||
		value.includes("淘汰")
	)
		return "error";
	if (
		value.includes("未入职") ||
		value.includes("待定") ||
		value.includes("中止") ||
		value.includes("放弃")
	)
		return "warning";
	if (
		value.includes("通过") ||
		value.includes("录用") ||
		value.includes("入职")
	)
		return "success";
	return undefined;
}

function hasRoundEvaluation(round: InterviewRoundEntry): boolean {
	return Boolean(
		round.comment?.trim() ||
			round.strengths?.trim() ||
			round.weaknesses?.trim() ||
			round.risks?.trim() ||
			round.roundScore?.trim() ||
			(round.dimensionScores &&
				Object.values(round.dimensionScores).some((v) => String(v).trim())),
	);
}

function dateRange(start: string | null, end: string | null): string {
	if (start && end) return start === end ? start : `${start} 至 ${end}`;
	return start ?? end ?? "";
}

/** 历史面试评价列表：按最近日期倒序独立呈现每次投递流程及各轮原始评语与维度分。 */
export function PersonInterviews({
	items,
}: {
	items: readonly InterviewEntry[];
}) {
	if (!items.length) {
		return (
			<Empty
				description="该候选人暂无可见的历史面试流程。"
				title="暂无历史面试记录"
			/>
		);
	}

	return (
		<section aria-label="历史面试记录" className="flex min-w-0 flex-col gap-3">
			<Text size="xs" type="tertiary">
				历史评价仅反映当时岗位与职级下的面试表现，不同流程评分不直接横向比较。
			</Text>
			<div className="flex min-w-0 flex-col gap-3">
				{items.map((process) => (
					<InterviewProcessCard key={process.id} process={process} />
				))}
			</div>
		</section>
	);
}

function InterviewProcessCard({ process }: { process: InterviewEntry }) {
	const seq = dots(process.jobSeqL1, process.jobSeqL2);
	const span = dateRange(process.appliedAt, process.endedAt);
	const hasEvaluation =
		process.overallScore?.trim() || process.rounds.some(hasRoundEvaluation);

	return (
		<Block as="article" gap={12} padding={16} variant="outlined">
			<div className="flex flex-wrap items-start justify-between gap-2">
				<div className="flex min-w-0 flex-col gap-1">
					<div className="flex flex-wrap items-center gap-1.5">
						<Text weight="medium">{process.jobTitle || "历史招聘流程"}</Text>
						{process.targetLevel && (
							<Tag size="small" variant="filled">
								{process.targetLevel}
							</Tag>
						)}
						{process.recruitment && (
							<Tag size="small" variant="filled">
								{process.recruitment}
							</Tag>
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
					{process.outcome && (
						<Tag color={interviewOutcomeColor(process.outcome)} size="small">
							{process.outcome}
						</Tag>
					)}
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
					{round.result && (
						<Tag color={interviewOutcomeColor(round.result)} size="small">
							{round.result}
						</Tag>
					)}
				</div>
			</div>

			{dimensions.length > 0 && (
				<div className="flex flex-wrap items-center gap-1.5">
					{dimensions.map(([name, value]) => (
						<Tag
							className="tabular-nums"
							key={name}
							size="small"
							variant="filled"
						>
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

			{(round.strengths || round.weaknesses || round.risks) && (
				<div className="flex flex-col gap-1.5">
					{round.strengths && (
						<div className="flex flex-col gap-0.5">
							<Text size="xs" type="secondary" weight="medium">
								优势
							</Text>
							<p
								className="read-cjk whitespace-pre-wrap text-fg text-sm"
								lang="zh"
							>
								{round.strengths}
							</p>
						</div>
					)}
					{round.weaknesses && (
						<div className="flex flex-col gap-0.5">
							<Text size="xs" type="secondary" weight="medium">
								不足
							</Text>
							<p
								className="read-cjk whitespace-pre-wrap text-fg text-sm"
								lang="zh"
							>
								{round.weaknesses}
							</p>
						</div>
					)}
					{round.risks && (
						<div className="flex flex-col gap-0.5">
							<span className="inline-flex items-center gap-1 font-medium text-warning-text text-xs">
								<Icon icon={TriangleAlertIcon} size={13} />
								风险点 / 待确认
							</span>
							<p
								className="read-cjk whitespace-pre-wrap text-fg text-sm"
								lang="zh"
							>
								{round.risks}
							</p>
						</div>
					)}
				</div>
			)}
		</div>
	);
}
