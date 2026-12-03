"use client";

import { Field } from "@base-ui/react/field";
import { Popover as BasePopover } from "@base-ui/react/popover";
import { CalendarIcon, CircleXIcon } from "lucide-react";
import {
	type KeyboardEvent,
	type ReactNode,
	type RefObject,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { cn } from "#/lib/utils";
import { defaultPortalContainer } from "./floating";
import { Icon } from "./icon";
import { type InputSize, type InputVariant, inputVariants } from "./input";

/*
 * 选一天或一个月。照 lobe-ui 的 DatePicker（antd 的 DatePicker 换成 lobe-ui 的令牌）与它的
 * 中文语言包：触发器和 Input 同高、同一套 size 与 variant，弹层和 Popover 同一个样子，面板里
 * 的格子大小、间距照原版。取值是字符串：按日 `YYYY-MM-DD`，按月 `YYYY-MM`，没选是 null；
 * `min`、`max` 用同一种写法。传进来的值不是这种写法（只有年份的简历日期）时原样显示，面板
 * 停在那一年。
 *
 * `variant="text"` 放在名单的一格里：触发器就是那个日期（`format` 定怎么写），画成
 * `ValueTrigger`，没有外框、日历图标和清空。
 *
 * 面板是一张格子：方向键挪一格（按月是一行三格），PageUp / PageDown 翻一个月（按月翻一年），
 * 加 Shift 翻一年，Home / End 到这一行的头尾，Enter 或空格选中，Esc 收起并回到触发器。
 * 页头点年份或月份换到选年、选月，选完回来。
 */

type Picker = "date" | "month";
type Panel = "date" | "month" | "year";

interface YMD {
	y: number;
	m: number;
	d: number;
}

const pad = (n: number) => String(n).padStart(2, "0");
const dateKey = ({ y, m, d }: YMD) => `${y}-${pad(m)}-${pad(d)}`;
const monthKey = ({ y, m }: Pick<YMD, "y" | "m">) => `${y}-${pad(m)}`;
const daysIn = (y: number, m: number) =>
	new Date(Date.UTC(y, m, 0)).getUTCDate();

function parse(value: string | null | undefined, picker: Picker) {
	const match =
		picker === "date"
			? /^(\d{4})-(\d{2})-(\d{2})$/.exec(value ?? "")
			: /^(\d{4})-(\d{2})$/.exec(value ?? "");
	if (!match) return null;
	const y = Number(match[1]);
	const m = Number(match[2]);
	const d = match[3] ? Number(match[3]) : 1;
	if (m < 1 || m > 12 || d < 1 || d > daysIn(y, m)) return null;
	return { y, m, d };
}

/** 往后挪几天，跨月跨年。 */
function addDays({ y, m, d }: YMD, days: number): YMD {
	const at = new Date(Date.UTC(y, m - 1, d + days));
	return {
		y: at.getUTCFullYear(),
		m: at.getUTCMonth() + 1,
		d: at.getUTCDate(),
	};
}

/** 往后挪几个月，日子落不下时取那个月最后一天。 */
function addMonths({ y, m, d }: YMD, months: number): YMD {
	const index = y * 12 + (m - 1) + months;
	const ny = Math.floor(index / 12);
	const nm = (index % 12) + 1;
	return { y: ny, m: nm, d: Math.min(d, daysIn(ny, nm)) };
}

function today(): YMD {
	const now = new Date();
	return { y: now.getFullYear(), m: now.getMonth() + 1, d: now.getDate() };
}

const WEEKDAYS = ["一", "二", "三", "四", "五", "六", "日"];

/** 一周从周一开始，周一是 0。 */
const weekday = ({ y, m, d }: YMD) =>
	(new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7;

/** 一个月的六行七列，前后补上邻月的日子。 */
function monthGrid(y: number, m: number): YMD[] {
	const first = addDays({ y, m, d: 1 }, -weekday({ y, m, d: 1 }));
	return Array.from({ length: 42 }, (_, i) => addDays(first, i));
}

interface DatePickerProps {
	value: string | null;
	onChange: (value: string | null) => void;
	/** 按日还是按月选。 */
	picker?: Picker;
	min?: string;
	max?: string;
	disabled?: boolean;
	invalid?: boolean;
	placeholder?: string;
	size?: InputSize;
	variant?: InputVariant | "text";
	/** 触发器上怎么写这个值，缺省原样写。 */
	format?: (value: string) => ReactNode;
	className?: string;
	"aria-label"?: string;
}

export function DatePicker({
	value,
	onChange,
	picker = "date",
	min,
	max,
	disabled,
	invalid,
	placeholder = picker === "date" ? "请选择日期" : "请选择月份",
	size = "middle",
	variant,
	format,
	className,
	"aria-label": ariaLabel,
}: DatePickerProps) {
	const [open, setOpen] = useState(false);
	const anchor = useRef<HTMLDivElement>(null);
	const textAnchor = useRef<HTMLButtonElement>(null);
	const cursorCell = useRef<HTMLButtonElement>(null);

	const shown = value ? (
		<span className="ui-date-picker-value">
			{format ? format(value) : value}
		</span>
	) : (
		<span className="ui-date-picker-placeholder">{placeholder}</span>
	);
	const popup = (
		/* 面板比外层弹出层宽，不进它的定位器，portal 到 body。 */
		<BasePopover.Portal container={defaultPortalContainer()}>
			<BasePopover.Positioner
				align="start"
				anchor={variant === "text" ? textAnchor : anchor}
				className="ui-popover-positioner"
				data-placement="bottomLeft"
				side="bottom"
				sideOffset={4}
			>
				<BasePopover.Popup
					aria-label={picker === "date" ? "选择日期" : "选择月份"}
					className="ui-popover-popup ui-date-picker-popup"
					initialFocus={cursorCell}
				>
					<PickerPanel
						cursorCell={cursorCell}
						max={max}
						min={min}
						onPick={(next) => {
							onChange(next);
							setOpen(false);
						}}
						picker={picker}
						value={value}
					/>
				</BasePopover.Popup>
			</BasePopover.Positioner>
		</BasePopover.Portal>
	);

	if (variant === "text")
		return (
			<BasePopover.Root onOpenChange={setOpen} open={open}>
				<BasePopover.Trigger
					aria-label={ariaLabel}
					className={cn("ui-value-trigger ui-date-picker-text", className)}
					disabled={disabled}
					ref={textAnchor}
					render={<button type="button" />}
				>
					{shown}
				</BasePopover.Trigger>
				{popup}
			</BasePopover.Root>
		);

	return (
		<div
			className={cn(
				inputVariants({ size, variant }),
				"ui-date-picker",
				className,
			)}
			data-disabled={disabled ? "" : undefined}
			data-filled={value ? "" : undefined}
			ref={anchor}
		>
			<BasePopover.Root onOpenChange={setOpen} open={open}>
				<BasePopover.Trigger
					disabled={disabled}
					render={
						<Field.Control
							aria-invalid={invalid || undefined}
							aria-label={ariaLabel}
							className="ui-date-picker-trigger"
							data-invalid={invalid ? "" : undefined}
							render={<button type="button" />}
						/>
					}
				>
					{shown}
				</BasePopover.Trigger>
				{popup}
			</BasePopover.Root>
			<span className="ui-input-slot ui-date-picker-suffix">
				<Icon
					className="ui-date-picker-icon"
					icon={CalendarIcon}
					size="small"
				/>
				{value && !disabled && (
					<button
						aria-label="清空"
						className="ui-date-picker-clear"
						onClick={() => onChange(null)}
						type="button"
					>
						<Icon icon={CircleXIcon} size="small" />
					</button>
				)}
			</span>
		</div>
	);
}

function PickerPanel({
	value,
	picker,
	min,
	max,
	cursorCell,
	onPick,
}: {
	value: string | null;
	picker: Picker;
	min?: string;
	max?: string;
	/** 光标所在的那一格，打开时焦点落在这里。 */
	cursorCell: RefObject<HTMLButtonElement | null>;
	onPick: (value: string) => void;
}) {
	const now = today();
	const start = (() => {
		const picked = parse(value, picker);
		if (picked) return picked;
		const year = /^(\d{4})/.exec(value ?? "");
		if (year) return { y: Number(year[1]), m: 1, d: 1 };
		const lower = parse(min, picker);
		const upper = parse(max, picker);
		const key = picker === "date" ? dateKey(now) : monthKey(now);
		if (lower && min && key < min) return lower;
		if (upper && max && key > max) return upper;
		return now;
	})();
	const [panel, setPanelState] = useState<Panel>(picker);
	const [cursor, setCursor] = useState<YMD>(start);
	const moved = useRef(false);

	// 光标挪了或换了面板，焦点跟到光标那一格。
	useLayoutEffect(() => {
		if (!moved.current) return;
		moved.current = false;
		cursorCell.current?.focus();
	});

	const move = (next: YMD) => {
		moved.current = true;
		setCursor(next);
	};
	const setPanel = (next: Panel) => {
		moved.current = true;
		setPanelState(next);
	};
	const outOfRange = (key: string, keyMin?: string, keyMax?: string) =>
		Boolean((keyMin && key < keyMin) || (keyMax && key > keyMax));
	const dateDisabled = (at: YMD) => outOfRange(dateKey(at), min, max);
	const monthDisabled = (at: YMD) =>
		picker === "date"
			? outOfRange(monthKey(at), min?.slice(0, 7), max?.slice(0, 7))
			: outOfRange(monthKey(at), min, max);
	const yearDisabled = (y: number) =>
		outOfRange(String(y), min?.slice(0, 4), max?.slice(0, 4));

	const decade = Math.floor(cursor.y / 10) * 10;

	const pickDate = (at: YMD) => {
		if (!dateDisabled(at)) onPick(dateKey(at));
	};
	const pickMonth = (at: YMD) => {
		if (monthDisabled(at)) return;
		if (picker === "month") onPick(monthKey(at));
		else move({ ...at, d: Math.min(cursor.d, daysIn(at.y, at.m)) });
		setPanel(picker);
	};
	const pickYear = (y: number) => {
		if (yearDisabled(y)) return;
		move({ y, m: cursor.m, d: Math.min(cursor.d, daysIn(y, cursor.m)) });
		setPanel(picker === "date" ? "date" : "month");
	};

	function onKeyDown(event: KeyboardEvent) {
		const shift = event.shiftKey;
		const step = (() => {
			if (panel === "date")
				switch (event.key) {
					case "ArrowLeft":
						return addDays(cursor, -1);
					case "ArrowRight":
						return addDays(cursor, 1);
					case "ArrowUp":
						return addDays(cursor, -7);
					case "ArrowDown":
						return addDays(cursor, 7);
					case "Home":
						return addDays(cursor, -weekday(cursor));
					case "End":
						return addDays(cursor, 6 - weekday(cursor));
					case "PageUp":
						return addMonths(cursor, shift ? -12 : -1);
					case "PageDown":
						return addMonths(cursor, shift ? 12 : 1);
				}
			const unit = panel === "month" ? 1 : 12;
			switch (event.key) {
				case "ArrowLeft":
					return addMonths(cursor, -unit);
				case "ArrowRight":
					return addMonths(cursor, unit);
				case "ArrowUp":
					return addMonths(cursor, -3 * unit);
				case "ArrowDown":
					return addMonths(cursor, 3 * unit);
				case "PageUp":
					return addMonths(cursor, panel === "month" ? -12 : -120);
				case "PageDown":
					return addMonths(cursor, panel === "month" ? 12 : 120);
			}
			return null;
		})();
		if (step) {
			event.preventDefault();
			move(step);
			return;
		}
		if (event.key === "Enter" || event.key === " ") {
			event.preventDefault();
			if (panel === "date") pickDate(cursor);
			else if (panel === "month") pickMonth(cursor);
			else pickYear(cursor.y);
		}
	}

	const header = (() => {
		if (panel === "date")
			return (
				<PanelHeader
					next={() => move(addMonths(cursor, 1))}
					prev={() => move(addMonths(cursor, -1))}
					superNext={() => move(addMonths(cursor, 12))}
					superPrev={() => move(addMonths(cursor, -12))}
				>
					<button
						className="ui-date-picker-view-button"
						onClick={() => setPanel("year")}
						type="button"
					>
						{cursor.y}年
					</button>
					<button
						className="ui-date-picker-view-button"
						onClick={() => setPanel("month")}
						type="button"
					>
						{cursor.m}月
					</button>
				</PanelHeader>
			);
		if (panel === "month")
			return (
				<PanelHeader
					superNext={() => move(addMonths(cursor, 12))}
					superPrev={() => move(addMonths(cursor, -12))}
				>
					<button
						className="ui-date-picker-view-button"
						onClick={() => setPanel("year")}
						type="button"
					>
						{cursor.y}年
					</button>
				</PanelHeader>
			);
		return (
			<PanelHeader
				superNext={() => move(addMonths(cursor, 120))}
				superPrev={() => move(addMonths(cursor, -120))}
			>
				<span>
					{decade}-{decade + 9}
				</span>
			</PanelHeader>
		);
	})();

	const picked = parse(value, picker);
	const nowKey = dateKey(now);
	const grid = monthGrid(cursor.y, cursor.m);

	return (
		<div className={cn("ui-date-picker-panel", `ui-date-picker-${panel}`)}>
			{header}
			<div className="ui-date-picker-body">
				{panel === "date" ? (
					<table className="ui-date-picker-content">
						<thead>
							<tr>
								{WEEKDAYS.map((w) => (
									<th key={w} scope="col">
										{w}
									</th>
								))}
							</tr>
						</thead>
						<tbody>
							{[0, 1, 2, 3, 4, 5].map((row) => (
								<tr key={row}>
									{grid.slice(row * 7, row * 7 + 7).map((at) => {
										const key = dateKey(at);
										return (
											<Cell
												cursor={key === dateKey(cursor)}
												cursorCell={cursorCell}
												disabled={dateDisabled(at)}
												inView={at.m === cursor.m}
												key={key}
												label={`${at.y}年${at.m}月${at.d}日`}
												onKeyDown={onKeyDown}
												onPick={() => pickDate(at)}
												selected={picked != null && key === dateKey(picked)}
												today={key === nowKey}
											>
												{at.d}
											</Cell>
										);
									})}
								</tr>
							))}
						</tbody>
					</table>
				) : panel === "month" ? (
					<table className="ui-date-picker-content">
						<tbody>
							{[0, 1, 2, 3].map((row) => (
								<tr key={row}>
									{[1, 2, 3].map((col) => {
										const at = { y: cursor.y, m: row * 3 + col, d: 1 };
										return (
											<Cell
												cursor={at.m === cursor.m}
												cursorCell={cursorCell}
												disabled={monthDisabled(at)}
												inView
												key={at.m}
												label={`${at.y}年${at.m}月`}
												onKeyDown={onKeyDown}
												onPick={() => pickMonth(at)}
												selected={
													picked != null &&
													picked.y === at.y &&
													picked.m === at.m
												}
												today={monthKey(at) === monthKey(now)}
											>
												{at.m}月
											</Cell>
										);
									})}
								</tr>
							))}
						</tbody>
					</table>
				) : (
					<table className="ui-date-picker-content">
						<tbody>
							{[0, 1, 2, 3].map((row) => (
								<tr key={row}>
									{[0, 1, 2].map((col) => {
										const y = decade - 1 + row * 3 + col;
										return (
											<Cell
												cursor={y === cursor.y}
												cursorCell={cursorCell}
												disabled={yearDisabled(y)}
												inView={y >= decade && y <= decade + 9}
												key={y}
												label={`${y}年`}
												onKeyDown={onKeyDown}
												onPick={() => pickYear(y)}
												selected={picked?.y === y}
												today={y === now.y}
											>
												{y}
											</Cell>
										);
									})}
								</tr>
							))}
						</tbody>
					</table>
				)}
			</div>
			{panel === "date" && picker === "date" && (
				<div className="ui-date-picker-footer">
					<button
						className="ui-date-picker-today"
						disabled={dateDisabled(now)}
						onClick={() => pickDate(now)}
						type="button"
					>
						今天
					</button>
				</div>
			)}
		</div>
	);
}

function PanelHeader({
	superPrev,
	prev,
	next,
	superNext,
	children,
}: {
	superPrev: () => void;
	prev?: () => void;
	next?: () => void;
	superNext: () => void;
	children: ReactNode;
}) {
	return (
		<div className="ui-date-picker-header">
			<button
				aria-label="上一年"
				className="ui-date-picker-arrow"
				data-dir="super-prev"
				onClick={superPrev}
				tabIndex={-1}
				type="button"
			>
				<span className="ui-date-picker-arrow-icon" />
			</button>
			{prev && (
				<button
					aria-label="上个月"
					className="ui-date-picker-arrow"
					data-dir="prev"
					onClick={prev}
					tabIndex={-1}
					type="button"
				>
					<span className="ui-date-picker-arrow-icon" />
				</button>
			)}
			<div className="ui-date-picker-header-view">{children}</div>
			{next && (
				<button
					aria-label="下个月"
					className="ui-date-picker-arrow"
					data-dir="next"
					onClick={next}
					tabIndex={-1}
					type="button"
				>
					<span className="ui-date-picker-arrow-icon" />
				</button>
			)}
			<button
				aria-label="下一年"
				className="ui-date-picker-arrow"
				data-dir="super-next"
				onClick={superNext}
				tabIndex={-1}
				type="button"
			>
				<span className="ui-date-picker-arrow-icon" />
			</button>
		</div>
	);
}

function Cell({
	cursor,
	cursorCell,
	disabled,
	inView,
	label,
	selected,
	today,
	onPick,
	onKeyDown,
	children,
}: {
	cursor: boolean;
	cursorCell: RefObject<HTMLButtonElement | null>;
	disabled: boolean;
	inView: boolean;
	label: string;
	selected: boolean;
	today: boolean;
	onPick: () => void;
	onKeyDown: (event: KeyboardEvent) => void;
	children: ReactNode;
}) {
	return (
		<td
			className="ui-date-picker-cell"
			data-disabled={disabled ? "" : undefined}
			data-in-view={inView ? "" : undefined}
		>
			<button
				aria-current={today ? "date" : undefined}
				aria-disabled={disabled || undefined}
				aria-label={label}
				aria-pressed={selected}
				className="ui-date-picker-cell-inner"
				data-in-view={inView ? "" : undefined}
				data-today={today ? "" : undefined}
				onClick={onPick}
				onKeyDown={onKeyDown}
				ref={cursor ? cursorCell : undefined}
				tabIndex={cursor ? 0 : -1}
				type="button"
			>
				{children}
			</button>
		</td>
	);
}
