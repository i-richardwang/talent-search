import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import type { ComponentProps, ReactNode } from "react";
import { cn } from "#/kernel/utils";

export function List({ className, ...props }: ComponentProps<"ul">) {
	return <ul className={cn("ui-list", className)} {...props} />;
}

interface ListItemProps
	extends Omit<useRender.ComponentProps<"a">, "title" | "children" | "href"> {
	title: ReactNode;
	description?: ReactNode;
	extra?: ReactNode;
	actions?: ReactNode;
	className?: string;
}

export function ListItem({
	title,
	description,
	extra,
	actions,
	className,
	render,
	...props
}: ListItemProps) {
	const clickable = Boolean(render);
	const link = useRender({
		defaultTagName: "a",
		props: mergeProps<"a">(props, {
			children: title,
			className: "ui-list-item-link",
		}),
		render,
		enabled: clickable,
	});
	return (
		<li
			className={cn(
				"ui-list-item",
				clickable && "ui-list-item-clickable",
				className,
			)}
		>
			<div className="ui-list-item-content">
				<div className="ui-list-item-title">{clickable ? link : title}</div>
				{description && <div className="ui-list-item-desc">{description}</div>}
			</div>
			{actions && <div className="ui-list-item-actions">{actions}</div>}
			{extra && <div className="ui-list-item-extra">{extra}</div>}
		</li>
	);
}

export function ListView({ className, ...props }: ComponentProps<"ul">) {
	return <ul className={cn("ui-list-view", className)} {...props} />;
}

export function ListViewHeader({
	pick,
	children,
	className,
}: {
	/** 不传则不留选择列；传 null 只占位，与带选择框的行对齐。 */
	pick?: ReactNode;
	children: ReactNode;
	className?: string;
}) {
	return (
		<li className={cn("ui-list-view-header", className)}>
			{pick !== undefined && <div className="ui-list-view-pick">{pick}</div>}
			<div className="min-w-0">{children}</div>
		</li>
	);
}

export function ListViewRow({
	pick,
	extra,
	current,
	children,
	className,
	...props
}: Omit<ComponentProps<"li">, "children"> & {
	/** 不传则不留选择列；传 null 只占位，与带选择框的行对齐。 */
	pick?: ReactNode;
	extra?: ReactNode;
	current?: boolean;
	children: ReactNode;
}) {
	return (
		<li
			className={cn("ui-list-view-row", className)}
			data-current={current ? "" : undefined}
			{...props}
		>
			{pick !== undefined && <div className="ui-list-view-pick">{pick}</div>}
			<div className="min-w-0">{children}</div>
			{extra && <div className="ui-list-view-extra">{extra}</div>}
		</li>
	);
}

export function ListViewLink({
	className,
	render,
	...props
}: useRender.ComponentProps<"a">) {
	return useRender({
		defaultTagName: "a",
		props: mergeProps<"a">(props, {
			className: cn("ui-list-view-link", className),
		}),
		render,
	});
}
