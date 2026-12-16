import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import { LoaderCircleIcon, type LucideIcon } from "lucide-react";
import { type ReactNode, useId } from "react";
import { cn } from "#/kernel/utils";
import {
	AccordionHeader,
	AccordionItem,
	AccordionPanel,
	AccordionRoot,
	AccordionTrigger,
} from "./accordion";
import { Icon } from "./icon";
import { Text } from "./text";

export function NavItem({
	icon,
	iconSize,
	loading,
	active,
	extra,
	actions,
	children,
	className,
	render,
	...props
}: Omit<useRender.ComponentProps<"a">, "children"> & {
	icon: LucideIcon;
	iconSize?: "small";
	loading?: boolean;
	active?: boolean;
	extra?: ReactNode;
	actions?: ReactNode;
	children: ReactNode;
}) {
	const link = useRender({
		defaultTagName: "a",
		props: mergeProps<"a">(props, {
			"aria-current": active ? "page" : undefined,
			className: cn("ui-nav-item", active && "ui-nav-item-active", className),
			children: (
				<>
					<span className="ui-nav-item-icon">
						<Icon
							icon={loading ? LoaderCircleIcon : icon}
							size={iconSize === "small" ? 14 : 18}
							spin={loading}
						/>
					</span>
					<Text className="ui-nav-item-title" ellipsis={{ tooltip: true }}>
						{children}
					</Text>
					{extra != null && <span className="ui-nav-item-extra">{extra}</span>}
				</>
			),
		}),
		render,
	});
	if (!actions) return link;
	return (
		<div className="ui-nav-item-root">
			{link}
			<div className="ui-nav-item-actions">{actions}</div>
		</div>
	);
}

export function NavSection({
	title,
	children,
}: {
	title: string;
	children: ReactNode;
}) {
	const heading = useId();
	return (
		<section aria-labelledby={heading}>
			<h2 id={heading} className="ui-nav-section-title">
				{title}
			</h2>
			{children}
		</section>
	);
}

export function NavGroups({
	value,
	onValueChange,
	children,
}: {
	value: string[];
	onValueChange: (value: string[]) => void;
	children: ReactNode;
}) {
	return (
		<AccordionRoot
			className="ui-nav-groups"
			onValueChange={onValueChange}
			value={value}
		>
			{children}
		</AccordionRoot>
	);
}

export function NavGroup({
	value,
	title,
	children,
}: {
	value: string;
	title: string;
	children: ReactNode;
}) {
	return (
		<AccordionItem value={value}>
			<AccordionHeader>
				<AccordionTrigger className="ui-nav-group-title">
					{title}
				</AccordionTrigger>
			</AccordionHeader>
			<AccordionPanel contentClassName="ui-nav-group-items">
				{children}
			</AccordionPanel>
		</AccordionItem>
	);
}
