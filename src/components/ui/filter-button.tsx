import { ChevronDownIcon } from "lucide-react";
import type { ComponentProps } from "react";
import {
	type DropdownItem,
	DropdownMenuPopup,
	DropdownMenuPortal,
	DropdownMenuPositioner,
	DropdownMenuRoot,
	DropdownMenuTrigger,
	renderDropdownMenuItems,
} from "#/components/ui/dropdown-menu";
import { Icon } from "#/components/ui/icon";
import { cn } from "#/lib/utils";

/* 筛选钮：名单上方那一排里的一维，点开是这一维的下拉菜单。 */
export function FilterButton({
	active = false,
	children,
	className,
	...props
}: ComponentProps<"button"> & {
	/** 这一维选了东西。 */
	active?: boolean;
}) {
	return (
		<button
			className={cn("ui-filter-button", className)}
			data-active={active || undefined}
			type="button"
			{...props}
		>
			{children}
			<Icon icon={ChevronDownIcon} size={12} />
		</button>
	);
}

/** 浮层触发器按它认出这是原生 `<button>`（见 `native-button.ts`）。 */
FilterButton.displayName = "FilterButton";

/** 一维里的一项。人数不写在项后面，筛完有多少人看名单表头。 */
export interface FilterOption<T extends string = string> {
	value: T;
	label: string;
	disabled?: boolean;
}

export type FilterSelectProps<T extends string = string> = {
	/** 这一维的名字。没选时钮上只写它，选了写「名字：取值」。 */
	label: string;
	options: readonly FilterOption<T>[];
} & (
	| {
			/** 单选：第一项是「不限」那一项，选它就是没选。 */
			multiple?: false;
			value: T;
			onChange: (value: T) => void;
	  }
	| {
			/** 多选：勾了东西时菜单末尾多一项「清除」。 */
			multiple: true;
			value: readonly T[];
			onChange: (value: T[]) => void;
	  }
);

/** 菜单里的项：单选选完就收起，多选可以接着勾。 */
export function filterSelectItems<T extends string>(
	props: FilterSelectProps<T>,
): DropdownItem[] {
	const { options } = props;
	if (!props.multiple)
		return [
			{
				closeOnClick: true,
				onValueChange: (next) => {
					const picked = options.find((o) => o.value === next);
					if (picked) props.onChange(picked.value);
				},
				options: options.map((o) => ({ ...o })),
				type: "radio",
				value: props.value,
			},
		];
	const { value, onChange } = props;
	const items: DropdownItem[] = options.map((o) => ({
		checked: value.includes(o.value),
		disabled: o.disabled,
		key: o.value,
		label: o.label,
		onCheckedChange: (checked) =>
			onChange(
				checked ? [...value, o.value] : value.filter((v) => v !== o.value),
			),
		type: "checkbox",
	}));
	if (value.length === 0) return items;
	return [
		...items,
		{ type: "divider" },
		{ key: "clear", label: "清除", onClick: () => onChange([]) },
	];
}

function pickedText<T extends string>(props: FilterSelectProps<T>) {
	const labelOf = (v: T) => props.options.find((o) => o.value === v)?.label;
	if (!props.multiple)
		return props.value === props.options[0]?.value
			? null
			: labelOf(props.value);
	if (props.value.length === 0) return null;
	if (props.value.length === 1) return labelOf(props.value[0] as T);
	return `${props.value.length} 项`;
}

/** 一维筛选：筛选钮加它的下拉菜单，单选或多选。 */
export function FilterSelect<T extends string>(props: FilterSelectProps<T>) {
	const picked = pickedText(props);
	return (
		<DropdownMenuRoot>
			<DropdownMenuTrigger>
				<FilterButton active={picked != null}>
					{picked == null ? props.label : `${props.label}：${picked}`}
				</FilterButton>
			</DropdownMenuTrigger>
			<DropdownMenuPortal>
				<DropdownMenuPositioner>
					<DropdownMenuPopup>
						{renderDropdownMenuItems(filterSelectItems(props))}
					</DropdownMenuPopup>
				</DropdownMenuPositioner>
			</DropdownMenuPortal>
		</DropdownMenuRoot>
	);
}
