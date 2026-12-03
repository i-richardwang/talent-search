import type {
	ComponentProps,
	KeyboardEvent,
	MouseEvent,
	ReactNode,
	SyntheticEvent,
} from "react";
import { cn } from "#/lib/utils";

/*
 * 表放在一块描边的 `Block` 里，圆角和外框归那块面，表自己不画圆角。
 *
 * - 整行可点：`TableRow` 的 `onActivate`。行进 Tab 序，回车、空格也触发；点在行里的
 *   控件上时归控件自己。通往详情的名字仍是一个真链接（`TextLink`），所在的格标
 *   `cellSlot="title"`。
 * - 勾选列：表头和每行的那一格标 `cellSlot="select"`，列宽收到勾选框那么宽，方框在格里居中。
 * - `narrow="stack"`：表的宽度不到 600px 时一行排成一段，装着表的那块面就是外框，段与段之间一道线。
 *   每段第一行是勾选框、名字（`cellSlot="title"`）和行尾动作（`cellSlot="extra"`），
 *   这三种格不写格名；其余每格左边是 `cellLabel`、右边是值，没有值的格不占一行。默认 `"scroll"` 是窄于表时横向滚动。
 */

interface TableProps
	extends Omit<ComponentProps<"table">, "className" | "style"> {
	className?: string;
	footer?: ReactNode;
	narrow?: "scroll" | "stack";
}

export function Table({
	className,
	footer,
	narrow = "scroll",
	...props
}: TableProps) {
	return (
		<div
			className={cn(
				"ui-table-wrapper",
				narrow === "stack" && "ui-table-narrow-stack",
				className,
			)}
		>
			<div className="ui-table">
				<div className="ui-table-container">
					<div className="ui-table-content">
						<table {...props} />
					</div>
				</div>
				{footer && <div className="ui-table-footer">{footer}</div>}
			</div>
		</div>
	);
}

export function TableHeader({ className, ...props }: ComponentProps<"thead">) {
	return <thead className={cn("ui-table-thead", className)} {...props} />;
}

export function TableBody({ className, ...props }: ComponentProps<"tbody">) {
	return <tbody className={cn("ui-table-tbody", className)} {...props} />;
}

/** 行里自己会响应点击的东西：点在它们上面时归它们，不算点了这一行。 */
const CONTROLS =
	"a, button, input, select, textarea, label, [role='button'], [role='checkbox'], [role='switch'], [role='menuitem']";

function hitsControl(event: SyntheticEvent<HTMLTableRowElement>) {
	const control = (event.target as Element).closest(CONTROLS);
	return control !== null && event.currentTarget.contains(control);
}

interface TableRowProps extends ComponentProps<"tr"> {
	onActivate?: () => void;
}

export function TableRow({
	className,
	onActivate,
	onClick,
	onKeyDown,
	...props
}: TableRowProps) {
	if (!onActivate)
		return (
			<tr
				className={cn("ui-table-row", className)}
				onClick={onClick}
				onKeyDown={onKeyDown}
				{...props}
			/>
		);

	const click = (event: MouseEvent<HTMLTableRowElement>) => {
		onClick?.(event);
		// 行里弹出的菜单、气泡渲染在别处，点击沿 React 树冒泡上来，不在这一行里，不算点开
		if (!event.currentTarget.contains(event.target as Node)) return;
		if (event.defaultPrevented || hitsControl(event)) return;
		// 带修饰键的点击是想开新标签页或多选，行没有地址可开，不当成打开
		if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
			return;
		// 拖选单元格里的字（抄工号）不算点开
		if (window.getSelection()?.toString()) return;
		onActivate();
	};
	const keyDown = (event: KeyboardEvent<HTMLTableRowElement>) => {
		onKeyDown?.(event);
		// 只处理焦点在行上时的按键；格里控件上的回车、空格归控件
		if (event.defaultPrevented || event.target !== event.currentTarget) return;
		if (event.key !== "Enter" && event.key !== " ") return;
		event.preventDefault();
		onActivate();
	};
	return (
		<tr
			className={cn("ui-table-row", className)}
			data-clickable=""
			onClick={click}
			onKeyDown={keyDown}
			tabIndex={0}
			{...props}
		/>
	);
}

interface TableHeadProps extends ComponentProps<"th"> {
	/** 勾选列的表头，和每行的 `cellSlot="select"` 同一列。 */
	cellSlot?: "select";
}

export function TableHead({ cellSlot, className, ...props }: TableHeadProps) {
	return (
		<th
			className={cn("ui-table-cell", className)}
			data-slot={cellSlot}
			scope="col"
			{...props}
		/>
	);
}

type TableCellProps = ComponentProps<"td"> & {
	/** 这一列占满表里剩下的宽度，自己不把表撑宽；里面的文字写不下就截断。一张表只给一列。 */
	fill?: boolean;
} & (
		| {
				/** 分段形态里这一格左边的格名，通常就是列头的字。 */
				cellLabel?: string;
				cellSlot?: undefined;
		  }
		| {
				cellLabel?: undefined;
				/**
				 * `select` 是勾选框，`title` 是名字，`extra` 是行尾的动作；分段形态里三者排成每段的第一行。
				 */
				cellSlot: "select" | "title" | "extra";
		  }
	);

export function TableCell({
	cellLabel,
	cellSlot,
	className,
	fill,
	...props
}: TableCellProps) {
	return (
		<td
			className={cn("ui-table-cell", className)}
			data-fill={fill || undefined}
			data-label={cellLabel}
			data-slot={cellSlot}
			{...props}
		/>
	);
}
