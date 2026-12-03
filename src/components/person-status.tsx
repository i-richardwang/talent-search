import { type ReactNode, useState } from "react";
import { TOUCH_INTENTS, type TouchIntent } from "#/ingestion/touch";
import {
	dayLabel,
	followUpLabel,
	followUpState,
	INTENT_UNKNOWN,
	NO_FOLLOW_UP,
	ownerLabel,
	STATUS_FIELD,
} from "#/lib/person-status";
import { MEMBER_STAGES, type MemberStage } from "#/lib/sourcing-list";
import { cn } from "#/lib/utils";
import { DatePicker } from "./ui/date-picker";
import {
	type DropdownItem,
	DropdownMenuPopup,
	DropdownMenuPortal,
	DropdownMenuPositioner,
	DropdownMenuRoot,
	DropdownMenuTrigger,
	renderDropdownMenuItems,
} from "./ui/dropdown-menu";
import { Tag } from "./ui/tag";
import { Text } from "./ui/text";
import { ValueTrigger } from "./ui/value-trigger";

/**
 * 人的状态的画法，名字和写法在 `lib/person-status.ts`。只有下次跟进逾期、今天到期上色，
 * 其余都是中性的：意向、阶段是灰底 Tag，跟进人和日期是正文。能改的取值画成 `ValueTrigger`，
 * 点开是下拉菜单的单选项或日期面板。
 */

/** 求职意向。传入的值先经过 `intentOf`：员工和空值都不画。 */
export function IntentTag({ intent }: { intent: string | null }) {
	if (!intent) return null;
	if ((INTENT_UNKNOWN as readonly string[]).includes(intent))
		return (
			<Text size="sm" type="tertiary">
				{intent}
			</Text>
		);
	return <Tag size="small">{intent}</Tag>;
}

/** 这个人在一份清单里的阶段。 */
export function StageTag({ stage }: { stage: MemberStage }) {
	return <Tag size="small">{stage}</Tag>;
}

/** 下次跟进：逾期红色，今天到期琥珀色，之后的日子是正文。 */
export function FollowUpDate({
	date,
	today,
}: {
	date: string | null | undefined;
	today: string;
}) {
	if (!date) return null;
	const state = followUpState(date, today);
	return (
		<span
			className={cn(
				"tabular-nums",
				state === "overdue" && "font-medium text-error",
				state === "today" && "font-medium text-warning",
			)}
			title={date}
		>
			{followUpLabel(date, today)}
		</span>
	);
}

/** 不带提醒色的日期，例如最近联系。 */
export function DayText({
	date,
	today,
}: {
	date: string | null | undefined;
	today: string;
}) {
	if (!date) return null;
	return (
		<span className="tabular-nums" title={date}>
			{dayLabel(date, today)}
		</span>
	);
}

/** 跟进人：「我」、人名或「未分配」，没有人时用次要色。 */
export function OwnerName({
	owner,
	viewerId,
}: {
	owner: { id: string | null | undefined; name: string | null | undefined };
	viewerId: string | null | undefined;
}) {
	const label = ownerLabel(owner, viewerId);
	return owner.id ? <span>{label}</span> : <Text type="tertiary">{label}</Text>;
}

/**
 * 一组取值画成下拉菜单的单选项，`label` 是这组选项的分组标题；选了就收起，选回当前值不算改。
 * 行内的取值和看板卡片的「…」菜单都用它，同一个取值在哪里改都是一样的画法。
 */
export function choiceItem<T extends string>({
	label,
	value,
	options,
	onChange,
}: {
	label?: string;
	value: T | null;
	options: readonly T[];
	onChange: (next: T) => void;
}): DropdownItem {
	return {
		closeOnClick: true,
		label,
		onValueChange: (next) => {
			const picked = options.find((v) => v === next);
			if (picked && picked !== value) onChange(picked);
		},
		options: options.map((v) => ({ label: v, value: v })),
		type: "radio",
		value: value ?? "",
	};
}

/**
 * 行内改一个取值：触发器就是当前值的画法，点开是 `choiceItem` 的单选项，`notice` 写成这组选项的
 * 分组标题。`onChange` 返回 Promise 时等它结束前触发器不可再点；失败的提示归调用处。
 */
function ValueSelect<T extends string>({
	label,
	value,
	options,
	notice,
	onChange,
	children,
}: {
	label: string;
	value: T | null;
	options: readonly T[];
	notice?: string;
	onChange: (next: T) => Promise<void> | void;
	children: ReactNode;
}) {
	const [saving, setSaving] = useState(false);
	return (
		<DropdownMenuRoot>
			<DropdownMenuTrigger>
				<ValueTrigger
					aria-label={`${label}：${value ?? "未填"}，点开修改`}
					disabled={saving}
				>
					{children}
				</ValueTrigger>
			</DropdownMenuTrigger>
			<DropdownMenuPortal>
				<DropdownMenuPositioner>
					<DropdownMenuPopup>
						{renderDropdownMenuItems([
							choiceItem({
								label: notice,
								onChange: async (picked) => {
									setSaving(true);
									try {
										await onChange(picked);
									} finally {
										setSaving(false);
									}
								},
								options,
								value,
							}),
						])}
					</DropdownMenuPopup>
				</DropdownMenuPositioner>
			</DropdownMenuPortal>
		</DropdownMenuRoot>
	);
}

/** 清单里的阶段，能改时点开换一个。 */
export function StageSelect({
	stage,
	onChange,
}: {
	stage: MemberStage;
	/** 不给就是只读。 */
	onChange?: (next: MemberStage) => Promise<void> | void;
}) {
	if (!onChange) return <StageTag stage={stage} />;
	return (
		<ValueSelect
			label={STATUS_FIELD.stage}
			onChange={onChange}
			options={MEMBER_STAGES}
			value={stage}
		>
			<StageTag stage={stage} />
		</ValueSelect>
	);
}

/**
 * 求职意向，能改时点开换一个：改意向就是登记一次今天的联系，由调用处保存。
 * 别人在保护期内跟进这个人时，`notice` 在选项上方说一句。
 */
export function IntentSelect({
	intent,
	notice,
	onChange,
}: {
	intent: string | null;
	notice?: string;
	/** 不给就是只读。 */
	onChange?: (next: TouchIntent) => Promise<void> | void;
}) {
	if (!onChange) return <IntentTag intent={intent} />;
	const value = TOUCH_INTENTS.find((v) => v === intent) ?? null;
	return (
		<ValueSelect
			label={STATUS_FIELD.intent}
			notice={notice}
			onChange={onChange}
			options={TOUCH_INTENTS}
			value={value}
		>
			<IntentTag intent={intent || INTENT_UNKNOWN[0]} />
		</ValueSelect>
	);
}

/**
 * 下次跟进，能改时点开是日期面板，只能选今天及以后。改日期也是登记一次今天的联系，
 * 由调用处保存；没有约的写 `NO_FOLLOW_UP`。
 */
export function FollowUpSelect({
	date,
	today,
	onChange,
}: {
	date: string | null | undefined;
	today: string;
	/** 不给就是只读。 */
	onChange?: (next: string) => Promise<void> | void;
}) {
	const [saving, setSaving] = useState(false);
	if (!onChange) return <FollowUpDate date={date} today={today} />;
	return (
		<DatePicker
			aria-label={`${STATUS_FIELD.nextFollowUp}：${date ?? NO_FOLLOW_UP}，点开修改`}
			disabled={saving}
			format={(value) => <FollowUpDate date={value} today={today} />}
			min={today}
			onChange={async (next) => {
				if (!next || next === date) return;
				setSaving(true);
				try {
					await onChange(next);
				} finally {
					setSaving(false);
				}
			}}
			placeholder={NO_FOLLOW_UP}
			value={date ?? null}
			variant="text"
		/>
	);
}
