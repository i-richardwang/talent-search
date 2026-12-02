import { touchIntentColor } from "#/components/person-touches";
import {
	DropdownMenuPopup,
	DropdownMenuPortal,
	DropdownMenuPositioner,
	DropdownMenuRoot,
	DropdownMenuTrigger,
	renderDropdownMenuItems,
} from "#/components/ui/dropdown-menu";
import { FilterButton } from "#/components/ui/filter-button";
import { Tag } from "#/components/ui/tag";
import { TOUCH_INTENTS } from "#/ingestion/touch";
import type { FollowFilter, IntentFilter } from "#/lib/talent-pool";

export const INTENT_FILTER_OPTIONS: readonly (readonly [
	IntentFilter | "",
	string,
])[] = [
	["", "全部状态"],
	["未触达", "未触达"],
	["已联系未明确", "已联系未明确"],
	...TOUCH_INTENTS.map((v) => [v, v] as const),
];

export const FOLLOW_FILTER_OPTIONS: readonly (readonly [
	FollowFilter | "",
	string,
])[] = [
	["", "全部日期"],
	["due", "今日及逾期"],
	["week", "7 天内跟进"],
	["unset", "未设跟进"],
];

/** 全站统一的候选人求职状态标签，用于外部人才池、寻访清单与人员总库。 */
export function CandidateIntentTag({ intent }: { intent?: string | null }) {
	if (!intent) return <span className="text-fg-tertiary">—</span>;
	return (
		<Tag color={touchIntentColor(intent)} size="small">
			{intent}
		</Tag>
	);
}

/** 全站统一的跟进进度双行单元格：首行展示带逾期/今日语义色的下次跟进日，次行展示最近联系日。 */
export function FollowUpProgress({
	nextFollowUpAt,
	lastTouchedAt,
	today,
}: {
	nextFollowUpAt?: string | null;
	lastTouchedAt?: string | null;
	today: string;
}) {
	if (!nextFollowUpAt && !lastTouchedAt)
		return <span className="text-fg-tertiary">—</span>;
	const overdue = Boolean(nextFollowUpAt && nextFollowUpAt < today);
	const dueToday = Boolean(nextFollowUpAt && nextFollowUpAt === today);
	return (
		<div className="flex flex-col gap-0.5 tabular-nums">
			{nextFollowUpAt && (
				<span
					className={
						overdue
							? "font-medium text-error"
							: dueToday
								? "font-medium text-warning"
								: "text-fg"
					}
				>
					{nextFollowUpAt}
					{overdue ? " · 逾期" : dueToday ? " · 今日" : ""}
				</span>
			)}
			{lastTouchedAt && (
				<span className="text-fg-tertiary text-xs">
					最近联系 {lastTouchedAt}
				</span>
			)}
		</div>
	);
}

/** 清单列表与首页卡片共用的推进热度摘要：待跟进与推进中计数加成员总数。 */
export function ListProgressMeta({
	members,
	inProgress,
	dueFollow,
	active = true,
}: {
	members: number;
	inProgress: number;
	dueFollow: number;
	active?: boolean;
}) {
	return (
		<span className="inline-flex items-center gap-1.5 tabular-nums">
			{active && dueFollow > 0 && (
				<Tag color="warning" size="small">
					{dueFollow} 待跟进
				</Tag>
			)}
			{active && inProgress > 0 && (
				<Tag color="info" size="small">
					{inProgress} 推进中
				</Tag>
			)}
			<span>{members} 人</span>
		</span>
	);
}

/** 单选筛选与排序菜单，供外部人才池与寻访清单共用。 */
export function SelectFilter<T extends string>({
	label,
	value,
	options,
	change,
}: {
	label: string;
	value: T;
	options: readonly (readonly [value: T, label: string])[];
	change: (v: T) => void;
}) {
	const allowed = new Set<string>(options.map(([optionValue]) => optionValue));
	return (
		<DropdownMenuRoot>
			<DropdownMenuTrigger>
				<FilterButton aria-label={label} active={value !== options[0]?.[0]}>
					{options.find((o) => o[0] === value)?.[1]}
				</FilterButton>
			</DropdownMenuTrigger>
			<DropdownMenuPortal>
				<DropdownMenuPositioner>
					<DropdownMenuPopup>
						{renderDropdownMenuItems([
							{
								type: "radio",
								value,
								options: options.map(([optionValue, optionLabel]) => ({
									value: optionValue,
									label: optionLabel,
								})),
								onValueChange: (next) => {
									if (allowed.has(next)) change(next as T);
								},
								closeOnClick: true,
							},
						])}
					</DropdownMenuPopup>
				</DropdownMenuPositioner>
			</DropdownMenuPortal>
		</DropdownMenuRoot>
	);
}
