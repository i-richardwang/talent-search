import {
	ArrowLeftIcon,
	CheckIcon,
	ChevronRightIcon,
	ListFilterIcon,
} from "lucide-react";
import { useState } from "react";
import { Button } from "#/components/ui/button";
import {
	type DropdownItem,
	DropdownMenuPopup,
	DropdownMenuPortal,
	DropdownMenuPositioner,
	DropdownMenuRoot,
	DropdownMenuTrigger,
	renderDropdownMenuItems,
} from "#/components/ui/dropdown-menu";
import { FilterButton } from "#/components/ui/filter-button";
import { Icon } from "#/components/ui/icon";
import { Popover } from "#/components/ui/popover";
import { cn } from "#/lib/utils";
import type { DimKey } from "#/search/dimensions";
import type { FilterField, TextFilter } from "../-lib/filters";
import type { View } from "../-lib/view-params";

/** 筛选维较少时全部直接露出；超过上限后仅露出高频维与已选维，其余收进「更多筛选」。 */
const DIRECT_MAX = 5;
const PRIMARY_COUNT = 4;
const PRIMARY_ORDER: readonly DimKey[] = [
	"talentType",
	"touchIntent",
	"level",
	"education",
	"seq",
];

function partitionFields(shown: readonly FilterField[]): {
	visible: FilterField[];
	overflow: FilterField[];
} {
	if (shown.length <= DIRECT_MAX) return { visible: [...shown], overflow: [] };

	const exposed = new Set<DimKey>();
	for (const key of PRIMARY_ORDER) {
		if (exposed.size >= PRIMARY_COUNT) break;
		if (shown.some((f) => f.key === key)) exposed.add(key);
	}
	for (const field of shown) {
		if (exposed.size >= PRIMARY_COUNT) break;
		exposed.add(field.key);
	}
	for (const field of shown) {
		if (field.values.length > 0) exposed.add(field.key);
	}

	const visible: FilterField[] = [];
	const overflow: FilterField[] = [];
	for (const field of shown) {
		if (exposed.has(field.key)) visible.push(field);
		else overflow.push(field);
	}
	return { visible, overflow };
}

/**
 * 名单正上方的筛选。筛选改的是视图，不是条件，不进线程。数不出人的维不出现；
 * 维度较多时常驻高频维与已选维，其余长尾维收进「更多筛选」面板按需展开。
 */
export function FilterBar({
	fields,
	textFilters,
	onChange,
}: {
	fields: FilterField[];
	textFilters: TextFilter[];
	onChange: (next: Partial<View>) => void;
}) {
	const shown = fields.filter((f) => f.options.length > 0);
	const { visible, overflow } = partitionFields(shown);
	const activeFields = shown.filter((f) => f.values.length > 0);
	const hasActive = textFilters.length > 0 || activeFields.length > 0;

	function clearAll() {
		const reset: Partial<View> = {};
		for (const t of textFilters) Object.assign(reset, t.clear);
		for (const f of activeFields) Object.assign(reset, f.set([]));
		onChange(reset);
	}

	return (
		<div
			aria-label="筛选"
			className="flex flex-wrap items-center gap-1"
			role="toolbar"
		>
			{textFilters.map((t) => (
				<FilterMenu
					active
					items={[
						{ key: "clear", label: "清除", onClick: () => onChange(t.clear) },
					]}
					key={t.key}
					label={`${t.title}：${t.value}`}
				/>
			))}
			{visible.map((field) => (
				<FilterMenu
					active={field.values.length > 0}
					items={fieldItems(field, onChange)}
					key={field.key}
					label={fieldLabel(field)}
				/>
			))}
			{overflow.length > 0 && (
				<MoreFilters allFields={shown} fields={overflow} onChange={onChange} />
			)}
			{hasActive && (
				<Button onClick={clearAll} size="small" type="text">
					清除筛选
				</Button>
			)}
		</div>
	);
}

function MoreFilters({
	allFields,
	fields,
	onChange,
}: {
	allFields: readonly FilterField[];
	fields: readonly FilterField[];
	onChange: (next: Partial<View>) => void;
}) {
	const [open, setOpen] = useState(false);
	const [activeKey, setActiveKey] = useState<DimKey | null>(null);
	const selected = activeKey
		? (allFields.find((f) => f.key === activeKey) ?? null)
		: null;

	function handleOpenChange(next: boolean) {
		setOpen(next);
		if (!next) setActiveKey(null);
	}

	return (
		<Popover
			className="w-64 p-1.5"
			content={
				selected ? (
					<div className="flex flex-col gap-1">
						<button
							className="flex items-center gap-1.5 rounded-md px-2 py-1.5 text-fg text-xs font-medium transition-colors hover:bg-fill-tertiary"
							onClick={() => setActiveKey(null)}
							type="button"
						>
							<Icon
								className="text-fg-secondary"
								icon={ArrowLeftIcon}
								size={13}
							/>
							<span>{selected.title}</span>
						</button>
						<div className="max-h-64 overflow-y-auto border-border-secondary border-t pt-1">
							{selected.options.map((o) => {
								const checked = selected.values.includes(o.value);
								const disabled = o.n === 0 && !checked;
								return (
									<button
										className={cn(
											"flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-start text-sm transition-colors",
											disabled
												? "cursor-not-allowed text-fg-quaternary"
												: "text-fg hover:bg-fill-tertiary",
										)}
										disabled={disabled}
										key={o.value}
										onClick={() => {
											if (selected.multi) {
												onChange(
													selected.set(
														checked
															? selected.values.filter((v) => v !== o.value)
															: [...selected.values, o.value],
													),
												);
											} else {
												onChange(selected.set(checked ? [] : [o.value]));
												handleOpenChange(false);
											}
										}}
										type="button"
									>
										<span className="flex size-3.5 shrink-0 items-center justify-center">
											{checked && (
												<Icon className="text-fg" icon={CheckIcon} size={13} />
											)}
										</span>
										<span className="min-w-0 flex-1 truncate">{o.label}</span>
										<span className="shrink-0 text-fg-tertiary text-xs tabular-nums">
											{o.n}
										</span>
									</button>
								);
							})}
						</div>
					</div>
				) : (
					<div className="flex max-h-72 flex-col overflow-y-auto">
						{fields.map((field) => (
							<button
								className="flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-start text-fg text-sm transition-colors hover:bg-fill-tertiary"
								key={field.key}
								onClick={() => setActiveKey(field.key)}
								type="button"
							>
								<span className="truncate">{field.title}</span>
								<span className="inline-flex shrink-0 items-center gap-1 text-fg-tertiary text-xs tabular-nums">
									{field.options.length}
									<Icon icon={ChevronRightIcon} size={13} />
								</span>
							</button>
						))}
					</div>
				)
			}
			nativeButton
			onOpenChange={handleOpenChange}
			open={open}
			placement="bottomLeft"
			popupProps={{ "aria-label": "更多筛选" }}
			trigger="click"
		>
			<FilterButton active={open}>
				<span className="inline-flex items-center gap-1">
					<Icon icon={ListFilterIcon} size={12} />
					<span>更多筛选</span>
				</span>
			</FilterButton>
		</Popover>
	);
}

function FilterMenu({
	active,
	label,
	items,
}: {
	active: boolean;
	label: string;
	items: DropdownItem[];
}) {
	return (
		<DropdownMenuRoot>
			<DropdownMenuTrigger>
				<FilterButton active={active}>{label}</FilterButton>
			</DropdownMenuTrigger>
			<DropdownMenuPortal>
				<DropdownMenuPositioner>
					<DropdownMenuPopup>
						{renderDropdownMenuItems(items)}
					</DropdownMenuPopup>
				</DropdownMenuPositioner>
			</DropdownMenuPortal>
		</DropdownMenuRoot>
	);
}

function fieldLabel(field: FilterField): string {
	const picked = field.options.filter((o) => field.values.includes(o.value));
	if (picked.length === 0) return field.title;
	if (picked.length === 1) return `${field.title}：${picked[0]?.label}`;
	return `${field.title}：${picked.length} 项`;
}

export function fieldItems(
	field: FilterField,
	onChange: (next: Partial<View>) => void,
): DropdownItem[] {
	// 数到 0 的一项点不了；选中的一项归零了也点得动，否则取消不掉
	const disabled = (o: FilterField["options"][number]) =>
		o.n === 0 && !field.values.includes(o.value);
	if (!field.multi)
		return [
			{
				onValueChange: (value) => onChange(field.set(value ? [value] : [])),
				options: [
					{ label: "不限", value: "" },
					...field.options.map((o) => ({
						disabled: disabled(o),
						extra: o.n,
						label: o.label,
						value: o.value,
					})),
				],
				type: "radio",
				value: field.values[0] ?? "",
			},
		];
	const items: DropdownItem[] = field.options.map((o) => ({
		checked: field.values.includes(o.value),
		disabled: disabled(o),
		extra: o.n,
		key: o.value,
		label: o.label,
		onCheckedChange: (checked) =>
			onChange(
				field.set(
					checked
						? [...field.values, o.value]
						: field.values.filter((v) => v !== o.value),
				),
			),
		type: "checkbox",
	}));
	if (field.values.length === 0) return items;
	return [
		...items,
		{ type: "divider" },
		{ key: "clear", label: "清除", onClick: () => onChange(field.set([])) },
	];
}
