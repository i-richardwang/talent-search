import { Button } from "#/components/ui/button";
import {
	DropdownMenuItemContent,
	DropdownMenuItemLabel,
	DropdownMenuPopup,
	DropdownMenuPortal,
	DropdownMenuPositioner,
	DropdownMenuRoot,
	DropdownMenuSubmenuArrow,
	DropdownMenuSubmenuRoot,
	DropdownMenuSubmenuTrigger,
	DropdownMenuTrigger,
	renderDropdownMenuItems,
} from "#/components/ui/dropdown-menu";
import {
	FilterButton,
	FilterSelect,
	type FilterSelectProps,
	filterSelectItems,
} from "#/components/ui/filter-button";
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
 * 维度较多时常驻高频维与已选维，其余长尾维收进「更多筛选」菜单。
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
				<FilterSelect
					key={t.key}
					label={t.title}
					onChange={(v) => {
						if (v === "") onChange(t.clear);
					}}
					options={[
						{ label: "不限", value: "" },
						{ label: t.value, value: t.value },
					]}
					value={t.value}
				/>
			))}
			{visible.map((field) => (
				<FilterSelect key={field.key} {...fieldSelect(field, onChange)} />
			))}
			{overflow.length > 0 && (
				<MoreFilters fields={overflow} onChange={onChange} />
			)}
			{hasActive && (
				<Button onClick={clearAll} size="small" type="text">
					清除筛选
				</Button>
			)}
		</div>
	);
}

/** 收起来的长尾维：一维一个子菜单，子菜单里的项和露在外面的筛选钮同一份。 */
function MoreFilters({
	fields,
	onChange,
}: {
	fields: readonly FilterField[];
	onChange: (next: Partial<View>) => void;
}) {
	return (
		<DropdownMenuRoot>
			<DropdownMenuTrigger>
				<FilterButton>更多筛选</FilterButton>
			</DropdownMenuTrigger>
			<DropdownMenuPortal>
				<DropdownMenuPositioner>
					<DropdownMenuPopup>
						{fields.map((field) => (
							<DropdownMenuSubmenuRoot key={field.key}>
								<DropdownMenuSubmenuTrigger label={field.title}>
									<DropdownMenuItemContent>
										<DropdownMenuItemLabel>{field.title}</DropdownMenuItemLabel>
										<DropdownMenuSubmenuArrow />
									</DropdownMenuItemContent>
								</DropdownMenuSubmenuTrigger>
								<DropdownMenuPortal>
									<DropdownMenuPositioner submenu>
										<DropdownMenuPopup>
											{renderDropdownMenuItems(
												filterSelectItems(fieldSelect(field, onChange)),
											)}
										</DropdownMenuPopup>
									</DropdownMenuPositioner>
								</DropdownMenuPortal>
							</DropdownMenuSubmenuRoot>
						))}
					</DropdownMenuPopup>
				</DropdownMenuPositioner>
			</DropdownMenuPortal>
		</DropdownMenuRoot>
	);
}

/**
 * 一维的筛选：单选的最前面是「不限」；数到 0 的一项点不了，选中的一项归零了也点得动，否则取消不掉。
 * 人数不写在项后面，名单表头那一个数就是筛完的结果。
 */
export function fieldSelect(
	field: FilterField,
	onChange: (next: Partial<View>) => void,
): FilterSelectProps {
	const options = field.options.map((o) => ({
		disabled: o.n === 0 && !field.values.includes(o.value),
		label: o.label,
		value: o.value,
	}));
	if (field.multi)
		return {
			label: field.title,
			multiple: true,
			onChange: (values) => onChange(field.set(values)),
			options,
			value: field.values,
		};
	return {
		label: field.title,
		onChange: (value) => onChange(field.set(value ? [value] : [])),
		options: [{ label: "不限", value: "" }, ...options],
		value: field.values[0] ?? "",
	};
}
