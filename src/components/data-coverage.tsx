import { Block } from "#/components/ui/block";
import { Tag } from "#/components/ui/tag";
import { Text } from "#/components/ui/text";
import type { peoplePage } from "#/server/data";

function Metric({ label, value }: { label: string; value: number }) {
	return (
		<div className="flex flex-col gap-0.5">
			<Text size="xs" type="tertiary">
				{label}
			</Text>
			<span className="font-semibold tabular-nums">{value}</span>
		</div>
	);
}

/** 人员总库的覆盖：主区是人数与面评覆盖，经历段的解析进度只有管理员拿得到，放在次级一行。 */
export function DataCoverage({
	overview: coverage,
}: {
	overview: Awaited<ReturnType<typeof peoplePage>>["overview"];
}) {
	const hasExternal = coverage.externalPeople > 0;
	const channels = Object.entries(coverage.byRecruitment);
	const { parsing } = coverage;

	return (
		<section aria-label="人才覆盖">
			<Block gap={12} padding={16} variant="outlined">
				<div className="flex items-baseline justify-between gap-2">
					<Text size="sm" weight="medium">
						人才覆盖
					</Text>
					<Text className="tabular-nums" size="xs" type="tertiary">
						可见总计 {coverage.totalPeople} 人
					</Text>
				</div>
				<div className="flex flex-wrap items-start gap-x-6 gap-y-2">
					<Metric label="在职员工" value={coverage.employees} />
					{hasExternal && (
						<Metric label="外部候选人" value={coverage.externalPeople} />
					)}
					{(hasExternal || coverage.withInterviews > 0) && (
						<>
							<Metric label="历史面试" value={coverage.withInterviews} />
							<Metric label="有效面评" value={coverage.withEvaluations} />
							<Metric label="缺少面评" value={coverage.missingEvaluations} />
						</>
					)}
				</div>
				{channels.length > 0 && (
					<div className="flex flex-wrap items-center gap-1.5 border-border-secondary border-t pt-2.5">
						<Text className="me-1" size="xs" type="tertiary">
							外部来源
						</Text>
						{channels.map(([channel, count]) => (
							<Tag
								className="tabular-nums"
								key={channel}
								size="small"
								variant="filled"
							>
								{channel} {count}
							</Tag>
						))}
					</div>
				)}
				{parsing && (
					<div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-border-secondary border-t pt-2.5 text-xs tabular-nums">
						<Text size="xs" type="tertiary">
							解析进度
						</Text>
						<Text size="xs" type="secondary">
							经历段 {parsing.total}
						</Text>
						<Text size="xs" type="secondary">
							已解析 {parsing.parsed}
						</Text>
						<Text size="xs" type="secondary">
							待解析 {parsing.pending}
						</Text>
					</div>
				)}
			</Block>
		</section>
	);
}
