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
import { cn } from "#/kernel/utils";

export function FilterButton({
	active = false,
	children,
	className,
	...props
}: ComponentProps<"button"> & {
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

// 供 native-button.ts 识别为原生 <button> 触发器。
FilterButton.displayName = "FilterButton";

export interface FilterOption<T extends string = string> {
	value: T;
	label: string;
	disabled?: boolean;
}

export type FilterSelectProps<T extends string = string> = {
	label: string;
	options: readonly FilterOption<T>[];
} & (
	| {
			/** 单选模式下约定 options[0] 为默认“不限”项，选中时按钮不高亮。 */
			multiple?: false;
			value: T;
			onChange: (value: T) => void;
	  }
	| {
			multiple: true;
			value: readonly T[];
			onChange: (value: T[]) => void;
	  }
);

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
