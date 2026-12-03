import { useState } from "react";
import { OwnerNotice, type OwnerNoticeTarget } from "#/components/person-owner";
import { touchIntentColor } from "#/components/person-touches";
import { usePoolPermissions } from "#/components/pool-permissions";
import { Button } from "#/components/ui/button";
import {
	DropdownMenuPopup,
	DropdownMenuPortal,
	DropdownMenuPositioner,
	DropdownMenuRoot,
	DropdownMenuTrigger,
	renderDropdownMenuItems,
} from "#/components/ui/dropdown-menu";
import { FilterButton } from "#/components/ui/filter-button";
import { Input } from "#/components/ui/input";
import { Popover } from "#/components/ui/popover";
import { Tag, type TagColor } from "#/components/ui/tag";
import { Text } from "#/components/ui/text";
import { toast } from "#/components/ui/toast";
import { TOUCH_INTENTS, type Touch, type TouchIntent } from "#/ingestion/touch";
import { MEMBER_STAGES, type MemberStage } from "#/lib/sourcing-list";
import type { FollowFilter, IntentFilter } from "#/lib/talent-pool";
import { cn } from "#/lib/utils";
import { recordTouch } from "#/server/talent-functions";

export const MEMBER_STAGE_FILTER_OPTIONS: readonly (readonly [
	MemberStage | "",
	string,
])[] = [["", "全部阶段"], ...MEMBER_STAGES.map((v) => [v, v] as const)];

const MEMBER_STAGE_COLOR: Record<MemberStage, TagColor | undefined> = {
	待评估: undefined,
	跟进中: "info",
	已推进: "success",
	暂不考虑: undefined,
};

const MEMBER_STAGE_DOT: Record<MemberStage, string> = {
	待评估: "bg-fg-quaternary",
	跟进中: "bg-info",
	已推进: "bg-success",
	暂不考虑: "bg-fg-quaternary",
};

/** 岗位推进阶段映射到系统语义色。 */
export function memberStageColor(stage: MemberStage): TagColor | undefined {
	return MEMBER_STAGE_COLOR[stage];
}

/** 岗位推进阶段在看板列头的圆点色。 */
export function memberStageDotClass(stage: MemberStage): string {
	return MEMBER_STAGE_DOT[stage];
}

/** 寻访清单成员在本清单里的阶段，行内快捷切换；不改候选人的求职意向。 */
export function QuickStagePopover({
	stage,
	disabled = false,
	onSelect,
}: {
	stage: MemberStage;
	disabled?: boolean;
	onSelect: (next: MemberStage) => Promise<void> | void;
}) {
	const [open, setOpen] = useState(false);
	const [saving, setSaving] = useState(false);

	if (disabled) {
		return (
			<Tag color={memberStageColor(stage)} size="small" variant="filled">
				{stage}
			</Tag>
		);
	}

	async function pick(next: MemberStage) {
		if (next === stage) {
			setOpen(false);
			return;
		}
		setSaving(true);
		try {
			await onSelect(next);
			setOpen(false);
		} finally {
			setSaving(false);
		}
	}

	return (
		<Popover
			trigger="click"
			className="w-56 p-3"
			content={
				<fieldset
					className="m-0 flex flex-col gap-2.5 border-0 p-0"
					onClick={(e) => e.stopPropagation()}
					onKeyDown={(e) => e.stopPropagation()}
				>
					<Text size="xs" type="secondary" weight="medium">
						切换本清单阶段
					</Text>
					<div className="flex flex-wrap gap-1.5">
						{MEMBER_STAGES.map((item) => {
							const active = stage === item;
							return (
								<button
									className="focus-ring cursor-pointer rounded-xs border-0 bg-transparent p-0 transition-opacity hover:opacity-80 disabled:cursor-not-allowed disabled:opacity-50"
									disabled={saving}
									key={item}
									onClick={() => void pick(item)}
									type="button"
								>
									<Tag
										color={memberStageColor(item)}
										size="small"
										variant={active ? "outlined" : "filled"}
									>
										{item}
									</Tag>
								</button>
							);
						})}
					</div>
				</fieldset>
			}
			onOpenChange={setOpen}
			open={open}
			placement="bottomLeft"
		>
			<button
				aria-label={`本清单阶段：${stage}，点击切换`}
				className="focus-ring inline-flex cursor-pointer items-center rounded-xs border-0 bg-transparent p-0 transition-opacity hover:opacity-80"
				onClick={(e) => e.stopPropagation()}
				title="点击切换本清单阶段"
				type="button"
			>
				<Tag color={memberStageColor(stage)} size="small" variant="filled">
					{stage}
				</Tag>
			</button>
		</Popover>
	);
}

export const INTENT_FILTER_OPTIONS: readonly (readonly [
	IntentFilter | "",
	string,
])[] = [
	["", "全部意向"],
	["未触达", "未触达"],
	["已联系未明确", "已联系未明确"],
	...TOUCH_INTENTS.map((v) => [v, v] as const),
];

export const FOLLOW_SORT_OPTIONS = [
	["follow", "跟进日从早到晚"],
	["recent", "联系日从新到旧"],
	["name", "姓名"],
] as const;

export const FOLLOW_FILTER_OPTIONS: readonly (readonly [
	FollowFilter | "",
	string,
])[] = [
	["", "全部日期"],
	["due", "今日及逾期"],
	["week", "7 天内跟进"],
	["unset", "未设跟进"],
];

/** 全站统一的候选人求职意向标签，用于外部人才池、寻访清单、我的跟进与人员总库。 */
export function CandidateIntentTag({ intent }: { intent?: string | null }) {
	if (!intent) return <span className="text-fg-tertiary">—</span>;
	return (
		<Tag color={touchIntentColor(intent)} size="small">
			{intent}
		</Tag>
	);
}

/** 行内快速更新候选人的求职意向与下次跟进日，避免每次微调都打开完整弹窗。 */
export function QuickStatusPopover({
	personId,
	owner,
	intent,
	nextFollowUpAt,
	today,
	canOperate,
	onSaved,
	onOpenFullTouch,
	saveTouch,
}: {
	personId: string;
	owner?: OwnerNoticeTarget;
	intent?: string | null;
	nextFollowUpAt?: string | null;
	today: string;
	canOperate: boolean;
	onSaved: () => Promise<void> | void;
	onOpenFullTouch?: () => void;
	saveTouch?: (person: string, touch: Touch) => Promise<void>;
}) {
	const { viewerId } = usePoolPermissions();
	const [open, setOpen] = useState(false);
	const [saving, setSaving] = useState(false);
	const [followDate, setFollowDate] = useState(nextFollowUpAt ?? "");

	if (!canOperate) return <CandidateIntentTag intent={intent} />;

	async function apply(nextIntent: TouchIntent | null, nextFollow?: string) {
		setSaving(true);
		try {
			const payload: Touch = {
				touched: today,
				intent: nextIntent,
				nextFollowUp: (nextFollow ?? followDate) || null,
				notes: "",
			};
			if (saveTouch) await saveTouch(personId, payload);
			else await recordTouch({ data: { person: personId, touch: payload } });
			setOpen(false);
			toast.success("已更新求职意向");
			await onSaved();
		} catch (error) {
			toast.error(error instanceof Error ? error.message : "状态更新失败");
		} finally {
			setSaving(false);
		}
	}

	return (
		<Popover
			trigger="click"
			className="w-60 p-3"
			content={
				<fieldset
					className="m-0 flex flex-col gap-3 border-0 p-0"
					onClick={(e) => e.stopPropagation()}
					onKeyDown={(e) => e.stopPropagation()}
				>
					<OwnerNotice action="更新状态" owner={owner} viewerId={viewerId} />
					<div className="flex flex-col gap-0.5">
						<Text size="xs" type="secondary" weight="medium">
							更新求职意向
						</Text>
						<Text size="xs" type="tertiary">
							候选人本人的求职意向，所有人才池与寻访清单共用
						</Text>
					</div>
					<div className="flex flex-wrap gap-1.5">
						{TOUCH_INTENTS.map((item) => {
							const active = intent === item;
							return (
								<button
									className="focus-ring cursor-pointer rounded-xs border-0 bg-transparent p-0 transition-opacity hover:opacity-80 disabled:cursor-not-allowed disabled:opacity-50"
									disabled={saving}
									key={item}
									onClick={() => void apply(item)}
									type="button"
								>
									<Tag
										color={touchIntentColor(item)}
										size="small"
										variant={active ? "outlined" : "filled"}
									>
										{item}
									</Tag>
								</button>
							);
						})}
					</div>
					<div className="flex flex-col gap-1.5 border-border-secondary border-t pt-2.5">
						<Text size="xs" type="secondary">
							下次跟进日（选填）
						</Text>
						<div className="flex items-center gap-1.5">
							<Input
								className="flex-1"
								disabled={saving}
								min={today}
								onChange={(e) => setFollowDate(e.target.value)}
								size="small"
								type="date"
								value={followDate}
							/>
							{followDate && (
								<Button
									disabled={saving}
									onClick={() =>
										void apply(
											TOUCH_INTENTS.find((v) => v === intent) ?? null,
											followDate,
										)
									}
									size="small"
									type="fill"
								>
									保存
								</Button>
							)}
						</div>
					</div>
					{onOpenFullTouch && (
						<div className="border-border-secondary border-t pt-2">
							<Button
								block
								onClick={() => {
									setOpen(false);
									onOpenFullTouch();
								}}
								size="small"
								type="text"
							>
								填写完整沟通纪要…
							</Button>
						</div>
					)}
				</fieldset>
			}
			onOpenChange={(next) => {
				if (next) setFollowDate(nextFollowUpAt ?? "");
				setOpen(next);
			}}
			open={open}
			placement="bottomLeft"
		>
			<button
				aria-label="点击更新求职意向"
				className="focus-ring inline-flex cursor-pointer items-center rounded-xs border-0 bg-transparent p-0 transition-opacity hover:opacity-80"
				onClick={(e) => e.stopPropagation()}
				title="点击更新求职意向"
				type="button"
			>
				{intent ? (
					<CandidateIntentTag intent={intent} />
				) : (
					<Tag size="small">未触达</Tag>
				)}
			</button>
		</Popover>
	);
}

/** 全站统一的跟进进度双行单元格：首行展示带逾期/今日语义色的下次跟进日，次行展示最近联系日。 */
export function FollowUpProgress({
	nextFollowUpAt,
	lastTouchedAt,
	today,
	compact = false,
}: {
	nextFollowUpAt?: string | null;
	lastTouchedAt?: string | null;
	today: string;
	compact?: boolean;
}) {
	if (!nextFollowUpAt && !lastTouchedAt)
		return <span className="text-fg-tertiary">—</span>;
	const overdue = Boolean(nextFollowUpAt && nextFollowUpAt < today);
	const dueToday = Boolean(nextFollowUpAt && nextFollowUpAt === today);
	return (
		<div className="flex flex-col gap-0.5 tabular-nums">
			{nextFollowUpAt && (
				<span
					className={cn(
						overdue
							? "font-medium text-error"
							: dueToday
								? "font-medium text-warning"
								: "text-fg",
						compact && "text-xs",
					)}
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
									const matched = options.find(([v]) => v === next);
									if (matched) change(matched[0]);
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

export function OwnerFilter({
	owners,
	value,
	change,
}: {
	owners: { id: string; name: string; count: number }[];
	value?: string;
	change: (owner: string | undefined) => void;
}) {
	const { operate, viewerId } = usePoolPermissions();
	return (
		<SelectFilter
			label="跟进人"
			value={value ?? ""}
			options={[
				["", "全部跟进人"],
				...(operate ? [["mine", "我负责的"] as const] : []),
				["unassigned", "未分配"],
				...owners
					.filter((o) => !operate || o.id !== viewerId)
					.map((o) => [o.id, `${o.name} · ${o.count}`] as const),
			]}
			change={(v) => change(v || undefined)}
		/>
	);
}
