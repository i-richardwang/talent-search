import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import { LoaderCircleIcon, type LucideIcon } from "lucide-react";
import { type ReactNode, useId } from "react";
import { cn } from "#/lib/utils";
import {
	AccordionHeader,
	AccordionItem,
	AccordionPanel,
	AccordionRoot,
	AccordionTrigger,
} from "./accordion";
import { Icon } from "./icon";
import { Text } from "./text";

/*
 * 一行就是一条链接：`render` 传路由的 `<Link>`；只打开什么的一行传 `render={<button type="button" />}`。
 * `actions` 画在链接外、盖在行尾，于是链接里不嵌别的动作。这一行说的那件事还在进行时给
 * `loading`：图标的位置换成转着的圈，做完换回图标。
 */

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
	/** `small` 给一长串同类的记录（最近搜索）；缺省给几个固定的入口。 */
	iconSize?: "small";
	loading?: boolean;
	active?: boolean;
	/** 始终可见的行尾辅助信息（如计数、状态徽章或快捷键），区别于悬停才出现的 `actions`。 */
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

/** `value` 是展开着的那几组，由使用方记住。 */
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
