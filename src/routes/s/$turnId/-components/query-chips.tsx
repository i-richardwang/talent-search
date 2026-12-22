import { CheckIcon, ChevronDownIcon, EyeOffIcon } from "lucide-react";
import type { ReactNode } from "react";
import {
	type DropdownItem,
	DropdownMenuHeader,
	DropdownMenuItemContent,
	DropdownMenuItemDesc,
	DropdownMenuItemIcon,
	DropdownMenuItemLabel,
	DropdownMenuItemLabelGroup,
	DropdownMenuPopup,
	DropdownMenuPortal,
	DropdownMenuPositioner,
	DropdownMenuRadioGroup,
	DropdownMenuRadioItemIndicator,
	DropdownMenuRadioItemPrimitive,
	DropdownMenuRoot,
	DropdownMenuTrigger,
	renderDropdownMenuItems,
} from "#/components/ui/dropdown-menu";
import {
	FilterChip,
	FilterChipClear,
	FilterChipLabel,
	FilterChipNote,
	FilterChipTrigger,
	FilterChipValue,
} from "#/components/ui/filter-chip";
import { Icon } from "#/components/ui/icon";
import { LEGACY_NOTE, MODE_NAME } from "#/kernel/search/condition-label";
import {
	isLegacy,
	MODES,
	type Mode,
	type QueryCondition,
	withOff,
} from "#/kernel/search/query";

const MODE_HINT: Record<Mode, string> = {
	must: "只保留满足此条件的人",
	boost: "满足此条件的人排在前面",
	exclude: "不保留有这类经历的人",
};

/** 排除说的是不要有某类经历的人，人员条件没有这一档。 */
const PERSON_MODES = MODES.filter((mode) => mode !== "exclude");

/** 切换为排除模式时移除 minMonths：排除仅判断是否存在匹配经历，不使用累计时长。 */
function withMode(c: QueryCondition, mode: Mode): QueryCondition {
	const { minMonths, ...rest } = c;
	return mode === "exclude" ? { ...rest, mode } : { ...c, mode };
}

export function QueryChips({
	conditions,
	onChange,
	children,
}: {
	conditions: readonly QueryCondition[];
	onChange: (next: QueryCondition[]) => void;
	/** 排在最后一条条件后面的操作。 */
	children?: ReactNode;
}) {
	if (conditions.length === 0 && !children) return null;

	return (
		<div className="flex flex-wrap items-center gap-1.5">
			{conditions.map((chip, index) => (
				<FilterChip dashed={Boolean(chip.off)} key={chip.id}>
					{isLegacy(chip) ? (
						<FilterChipLabel>
							<Icon icon={EyeOffIcon} />
							<FilterChipValue>{chip.label}</FilterChipValue>
							<FilterChipNote>{LEGACY_NOTE}</FilterChipNote>
						</FilterChipLabel>
					) : (
						<ChipMenu
							chip={chip}
							onChange={(next) => onChange(conditions.with(index, next))}
						/>
					)}
					{conditions.length > 1 && (
						<FilterChipClear
							label={`删除条件「${chip.label}」`}
							onClear={() => onChange(conditions.toSpliced(index, 1))}
						/>
					)}
				</FilterChip>
			))}
			{children}
		</div>
	);
}

function ChipMenu({
	chip,
	onChange,
}: {
	chip: QueryCondition;
	onChange: (next: QueryCondition) => void;
}) {
	const modes = chip.from === "person" ? PERSON_MODES : MODES;
	const actions: DropdownItem[] = [
		{ type: "divider" },
		{
			checked: !chip.off,
			key: "on",
			label: "启用",
			onCheckedChange: (on) => onChange(withOff(chip, on ? null : "user")),
			type: "switch",
		},
	];
	return (
		<DropdownMenuRoot>
			<DropdownMenuTrigger>
				<FilterChipTrigger
					aria-label={[MODE_NAME[chip.mode], chip.label, chip.off && "已停用"]
						.filter(Boolean)
						.join("，")}
				>
					{chip.off && <Icon icon={EyeOffIcon} />}
					<FilterChipValue>{chip.label}</FilterChipValue>
					{chip.mode !== "must" && (
						<FilterChipNote>{MODE_NAME[chip.mode]}</FilterChipNote>
					)}
					<Icon icon={ChevronDownIcon} />
				</FilterChipTrigger>
			</DropdownMenuTrigger>
			<DropdownMenuPortal>
				<DropdownMenuPositioner>
					<DropdownMenuPopup>
						{chip.off && (
							<DropdownMenuHeader className="max-w-64 text-fg-secondary text-xs">
								{`已停用，重新启用后仍为「${MODE_NAME[chip.mode]}」。`}
							</DropdownMenuHeader>
						)}
						<DropdownMenuRadioGroup
							onValueChange={(mode: Mode) => onChange(withMode(chip, mode))}
							value={chip.mode}
						>
							{modes.map((mode) => (
								<DropdownMenuRadioItemPrimitive
									key={mode}
									label={MODE_NAME[mode]}
									value={mode}
								>
									<DropdownMenuItemContent>
										<DropdownMenuItemIcon>
											<DropdownMenuRadioItemIndicator>
												<Icon icon={CheckIcon} />
											</DropdownMenuRadioItemIndicator>
										</DropdownMenuItemIcon>
										<DropdownMenuItemLabelGroup>
											<DropdownMenuItemLabel>
												{MODE_NAME[mode]}
											</DropdownMenuItemLabel>
											<DropdownMenuItemDesc>
												{MODE_HINT[mode]}
											</DropdownMenuItemDesc>
										</DropdownMenuItemLabelGroup>
									</DropdownMenuItemContent>
								</DropdownMenuRadioItemPrimitive>
							))}
						</DropdownMenuRadioGroup>
						{renderDropdownMenuItems(actions, { reserveIconSpace: true })}
					</DropdownMenuPopup>
				</DropdownMenuPositioner>
			</DropdownMenuPortal>
		</DropdownMenuRoot>
	);
}
