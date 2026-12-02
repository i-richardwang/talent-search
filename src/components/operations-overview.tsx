import { ChevronRightIcon } from "lucide-react";
import { memberStageDotClass } from "#/components/candidate-status";
import { Block } from "#/components/ui/block";
import { Icon } from "#/components/ui/icon";
import { Progress } from "#/components/ui/progress";
import { Tag } from "#/components/ui/tag";
import { Text } from "#/components/ui/text";
import type { MemberStage } from "#/lib/sourcing-list";
import { cn } from "#/lib/utils";
import type { OperationsOverview } from "#/server/operations";

const FUNNEL_MAIN_STAGES: readonly MemberStage[] = [
	"待评估",
	"待联系",
	"沟通中",
	"面试中",
	"已转化",
];

function Metric({
	label,
	value,
	tone = "default",
}: {
	label: string;
	value: number;
	tone?: "default" | "warning" | "info" | "success";
}) {
	return (
		<div className="flex flex-col gap-0.5">
			<Text size="xs" type="tertiary">
				{label}
			</Text>
			<span
				className={cn(
					"font-semibold text-base tabular-nums leading-tight",
					tone === "warning"
						? "text-warning"
						: tone === "info"
							? "text-info"
							: tone === "success"
								? "text-success"
								: "text-fg",
				)}
			>
				{value}
			</span>
		</div>
	);
}

/** `/lists` 页顶部的极简寻访转化漏斗概览条，展示进行中清单规模与各推进阶段人次分布。 */
export function SourcingFunnelOverview({
	funnel,
}: {
	funnel: OperationsOverview["funnel"];
}) {
	if (funnel.activeLists === 0) return null;
	const paused = funnel.membershipsByStage.暂缓 ?? 0;

	return (
		<Block
			aria-label="寻访转化漏斗"
			as="section"
			gap={12}
			padding={16}
			variant="outlined"
		>
			<div className="flex flex-wrap items-baseline justify-between gap-2">
				<Text size="sm" weight="medium">
					寻访转化漏斗
				</Text>
				<Text className="tabular-nums" size="xs" type="tertiary">
					{funnel.activeLists} 份进行中清单 · {funnel.totalMemberships} 人次（
					{funnel.totalUniquePeople} 人）
				</Text>
			</div>
			<div className="flex flex-wrap items-center gap-x-2 gap-y-2">
				{FUNNEL_MAIN_STAGES.map((stage, index) => (
					<div className="flex items-center gap-2" key={stage}>
						<div className="flex items-center gap-1.5 rounded-sm bg-fill-tertiary/70 px-2.5 py-1.5">
							<span
								aria-hidden="true"
								className={cn(
									"inline-block size-2 shrink-0 rounded-full",
									memberStageDotClass(stage),
								)}
							/>
							<span className="text-fg-secondary text-xs">{stage}</span>
							<span className="font-semibold text-fg text-sm tabular-nums">
								{funnel.membershipsByStage[stage] ?? 0}
							</span>
						</div>
						{index < FUNNEL_MAIN_STAGES.length - 1 && (
							<Icon
								className="text-fg-quaternary"
								icon={ChevronRightIcon}
								size={13}
							/>
						)}
					</div>
				))}
				<span
					aria-hidden="true"
					className="mx-1 hidden h-4 w-px bg-border-secondary sm:inline-block"
				/>
				<div className="flex items-center gap-1.5 rounded-sm bg-fill-tertiary/40 px-2.5 py-1.5">
					<span
						aria-hidden="true"
						className={cn(
							"inline-block size-2 shrink-0 rounded-full",
							memberStageDotClass("暂缓"),
						)}
					/>
					<span className="text-fg-tertiary text-xs">暂缓</span>
					<span className="font-medium text-fg-secondary text-sm tabular-nums">
						{paused}
					</span>
				</div>
			</div>
		</Block>
	);
}

/** `/data` 页顶部的轻量人才覆盖与触达运营概览：纯内部账号仅展示在职覆盖，不出现空白外池卡片。 */
export function TalentOperationsOverview({
	overview,
}: {
	overview: OperationsOverview;
}) {
	const { coverage, outreach } = overview;
	const hasExternal = coverage.externalPeople > 0;
	const channels = Object.entries(coverage.byRecruitment).filter(
		([, count]) => count > 0,
	);

	return (
		<section
			aria-label="人才覆盖与运营概览"
			className={cn("grid grid-cols-1 gap-3", hasExternal && "lg:grid-cols-2")}
		>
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
						</>
					)}
				</div>
				{hasExternal && channels.length > 0 && (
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
			</Block>

			{hasExternal && (
				<Block gap={12} padding={16} variant="outlined">
					<div className="flex items-baseline justify-between gap-2">
						<Text size="sm" weight="medium">
							触达运营
						</Text>
						<Text className="tabular-nums" size="xs" type="tertiary">
							触达率{" "}
							{Math.round(
								(outreach.contacted / Math.max(1, coverage.externalPeople)) *
									100,
							)}
							%
						</Text>
					</div>
					<div className="flex flex-wrap items-start gap-x-6 gap-y-2">
						<Metric
							label="已分配跟进人"
							tone={outreach.assignedOwners > 0 ? "info" : "default"}
							value={outreach.assignedOwners}
						/>
						<Metric label="已触达" value={outreach.contacted} />
						<Metric
							label="待跟进"
							tone={outreach.dueFollow > 0 ? "warning" : "default"}
							value={outreach.dueFollow}
						/>
					</div>
					<div className="flex flex-col gap-1 border-border-secondary border-t pt-2.5">
						<Progress
							aria-label="外部候选人触达覆盖"
							max={Math.max(1, coverage.externalPeople)}
							value={Math.min(outreach.contacted, coverage.externalPeople)}
						/>
						<div className="flex flex-wrap items-center justify-between gap-2 text-fg-tertiary text-xs tabular-nums">
							<span>
								已分配 {outreach.assignedOwners} / {coverage.externalPeople} 人
							</span>
							<span>
								未分配{" "}
								{Math.max(0, coverage.externalPeople - outreach.assignedOwners)}{" "}
								人
							</span>
						</div>
					</div>
				</Block>
			)}
		</section>
	);
}
