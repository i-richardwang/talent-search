import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import { LoaderCircleIcon, type LucideIcon } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";
import { cn } from "#/kernel/utils";
import { Icon } from "./icon";

export function GroupBlock({
	title,
	description,
	action,
	className,
	children,
}: {
	title?: string;
	description?: ReactNode;
	action?: ReactNode;
	className?: string;
	children: ReactNode;
}) {
	const hasHeader = Boolean(title || description || action);
	return (
		<section aria-label={title} className={cn("ui-group-block", className)}>
			{hasHeader && (
				<div className="ui-group-block-header">
					<div className="ui-group-block-heading">
						{title && <h2 className="ui-group-block-title">{title}</h2>}
						{description && (
							<p className="ui-group-block-description">{description}</p>
						)}
					</div>
					{action && <div className="ui-group-block-action-slot">{action}</div>}
				</div>
			)}
			<div className="ui-group-block-items">{children}</div>
		</section>
	);
}

export function GroupBlockItem({
	icon,
	title,
	description,
	extra,
	loading,
	variant = "record",
	className,
	render,
	...props
}: Omit<useRender.ComponentProps<"a">, "title" | "children"> & {
	icon: LucideIcon;
	title: ReactNode;
	description?: ReactNode;
	extra?: ReactNode;
	loading?: boolean;
	variant?: "record" | "prose";
}) {
	const prose = variant === "prose";
	return useRender({
		defaultTagName: "a",
		props: mergeProps<"a">(props, {
			className: cn(
				"ui-group-block-item",
				prose && "ui-group-block-item-prose",
				className,
			),
			children: (
				<>
					<span className="ui-group-block-item-icon">
						<Icon
							icon={loading ? LoaderCircleIcon : icon}
							size={prose ? 18 : 16}
							spin={loading}
						/>
					</span>
					<span className="ui-group-block-item-text">
						<span className="ui-group-block-item-title">{title}</span>
						{description && (
							<span className="ui-group-block-item-description">
								{description}
							</span>
						)}
					</span>
					{extra && <span className="ui-group-block-item-extra">{extra}</span>}
				</>
			),
		}),
		render,
	});
}

export function GroupBlockAction({
	className,
	type = "button",
	...props
}: ComponentProps<"button">) {
	return (
		<button
			className={cn("ui-group-block-action", className)}
			type={type}
			{...props}
		/>
	);
}
