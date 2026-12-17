import type {
	ComponentProps,
	KeyboardEvent,
	MouseEvent,
	ReactNode,
	SyntheticEvent,
} from "react";
import { cn } from "#/kernel/utils";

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
		// 忽略从 Portal 沿 React 树冒泡到当前行的点击。
		if (!event.currentTarget.contains(event.target as Node)) return;
		if (event.defaultPrevented || hitsControl(event)) return;
		if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
			return;
		if (window.getSelection()?.toString()) return;
		onActivate();
	};
	const keyDown = (event: KeyboardEvent<HTMLTableRowElement>) => {
		onKeyDown?.(event);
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
	fill?: boolean;
} & (
		| {
				cellLabel?: string;
				cellSlot?: undefined;
		  }
		| {
				cellLabel?: undefined;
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
