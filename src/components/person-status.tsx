import { type ReactNode, useState } from "react";
import {
	dayLabel,
	followUpLabel,
	followUpState,
	INTENT_UNKNOWN,
	NO_FOLLOW_UP,
	ownerLabel,
	STATUS_FIELD,
} from "#/kernel/person-status";
import { MEMBER_STAGES, type MemberStage } from "#/kernel/sourcing-list";
import { TOUCH_INTENTS, type TouchIntent } from "#/kernel/touch";
import { cn } from "#/kernel/utils";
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

export function StageTag({ stage }: { stage: MemberStage }) {
	return <Tag size="small">{stage}</Tag>;
}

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

export function StageSelect({
	stage,
	onChange,
}: {
	stage: MemberStage;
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

export function IntentSelect({
	intent,
	notice,
	onChange,
}: {
	intent: string | null;
	notice?: string;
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

export function FollowUpSelect({
	date,
	today,
	onChange,
}: {
	date: string | null | undefined;
	today: string;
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
