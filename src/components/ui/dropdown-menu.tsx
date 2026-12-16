"use client";

import { Menu } from "@base-ui/react/menu";
import { Switch as BaseSwitch } from "@base-ui/react/switch";
import { CheckIcon, type LucideIcon } from "lucide-react";
import { animate, motionValue } from "motion";
import { useReducedMotion } from "motion/react";
import {
	type ComponentProps,
	type CSSProperties,
	type Key,
	type ReactElement,
	type ReactNode,
	useEffect,
	useRef,
	useState,
} from "react";
import {
	defaultPortalContainer,
	triggerRender,
} from "#/components/ui/floating";
import { Icon } from "#/components/ui/icon";
import { resolveNativeButton } from "#/components/ui/native-button";
import { cn } from "#/kernel/utils";

interface MenuItemType {
	danger?: boolean;
	disabled?: boolean;
	icon?: LucideIcon;
	key: Key;
	label: string;
	onClick?: () => void;
	type?: undefined;
}

interface MenuCheckboxItemType {
	checked: boolean;
	disabled?: boolean;
	extra?: ReactNode;
	key: Key;
	label: string;
	onCheckedChange: (checked: boolean) => void;
	type: "checkbox";
}

interface MenuRadioGroupType {
	closeOnClick?: boolean;
	label?: string;
	onValueChange: (value: string) => void;
	options: {
		desc?: string;
		disabled?: boolean;
		extra?: ReactNode;
		label: string;
		value: string;
	}[];
	type: "radio";
	value: string;
}

interface MenuItemGroupType {
	children: MenuItemType[];
	label: string;
	type: "group";
}

interface MenuDividerType {
	type: "divider";
}

interface MenuSwitchItemType {
	checked: boolean;
	key: Key;
	label: string;
	onCheckedChange: (checked: boolean) => void;
	type: "switch";
}

export type DropdownItem =
	| MenuItemType
	| MenuItemGroupType
	| MenuDividerType
	| MenuSwitchItemType
	| MenuCheckboxItemType
	| MenuRadioGroupType;

export const DropdownMenuRoot: typeof Menu.Root = (props) => (
	<Menu.Root modal={false} {...props} />
);

export const DropdownMenuRadioGroup = Menu.RadioGroup;
export const DropdownMenuSubmenuRoot = Menu.SubmenuRoot;
export const DropdownMenuRadioItemIndicator = Menu.RadioItemIndicator;

// 触发器不附加 ui-* 类名：styles.css 的通用焦点环会跳过 ui-* 元素，打开态背景由 [aria-haspopup="menu"][data-popup-open] 控制。
export function DropdownMenuTrigger({ children }: { children: ReactElement }) {
	return (
		<Menu.Trigger
			nativeButton={resolveNativeButton(children)}
			render={triggerRender(children)}
		/>
	);
}

export function DropdownMenuPortal({ children }: { children: ReactNode }) {
	return (
		<Menu.Portal container={defaultPortalContainer()}>{children}</Menu.Portal>
	);
}

export function DropdownMenuPositioner({
	align = "start",
	children,
	submenu = false,
}: {
	align?: "start" | "end";
	children: ReactNode;
	submenu?: boolean;
}) {
	return (
		<Menu.Positioner
			className="ui-dropdown-menu-positioner"
			data-submenu={submenu || undefined}
			{...(submenu
				? { alignOffset: -4, sideOffset: -1 }
				: { align, side: "bottom", sideOffset: 6 })}
		>
			{children}
		</Menu.Positioner>
	);
}

export function DropdownMenuPopup({
	children,
	className,
}: {
	children: ReactNode;
	className?: string;
}) {
	return (
		<Menu.Popup className={cn("ui-dropdown-menu-popup", className)}>
			{children}
		</Menu.Popup>
	);
}

export function DropdownMenuHeader({
	children,
	className,
}: {
	children: ReactNode;
	className?: string;
}) {
	return (
		<div
			className={cn("ui-dropdown-menu-header", className)}
			data-slot="header"
		>
			{children}
		</div>
	);
}

function DropdownMenuItem({
	danger,
	...rest
}: ComponentProps<typeof Menu.Item> & { danger?: boolean }) {
	return (
		<Menu.Item
			{...rest}
			className={cn(
				"ui-dropdown-menu-item",
				danger && "ui-dropdown-menu-danger",
			)}
		/>
	);
}

export function DropdownMenuSubmenuTrigger(
	props: Omit<ComponentProps<typeof Menu.SubmenuTrigger>, "className">,
) {
	return <Menu.SubmenuTrigger {...props} className="ui-dropdown-menu-item" />;
}

export function DropdownMenuRadioItemPrimitive(
	props: ComponentProps<typeof Menu.RadioItem>,
) {
	return <Menu.RadioItem {...props} className="ui-dropdown-menu-item" />;
}

export function DropdownMenuItemContent({ children }: { children: ReactNode }) {
	return <div className="ui-dropdown-menu-item-content">{children}</div>;
}

export function DropdownMenuItemIcon({ children }: { children?: ReactNode }) {
	return <span className="ui-dropdown-menu-icon">{children}</span>;
}

export function DropdownMenuItemLabelGroup({
	children,
}: {
	children: ReactNode;
}) {
	return <div className="ui-dropdown-menu-label-group">{children}</div>;
}

export function DropdownMenuItemLabel({ children }: { children: ReactNode }) {
	return <span className="ui-dropdown-menu-label">{children}</span>;
}

export function DropdownMenuItemDesc({ children }: { children: ReactNode }) {
	return <span className="ui-dropdown-menu-desc">{children}</span>;
}

export function DropdownMenuItemExtra({ children }: { children: ReactNode }) {
	return <span className="ui-dropdown-menu-extra">{children}</span>;
}

export function DropdownMenuSubmenuArrow() {
	return (
		<span className="ui-dropdown-menu-submenu-arrow">
			<svg
				aria-hidden="true"
				fill="currentColor"
				stroke="currentColor"
				strokeLinejoin="round"
				strokeWidth={1.5}
				viewBox="0 0 16 16"
			>
				<path d="M6 5l4 3-4 3z" />
			</svg>
		</span>
	);
}

const THUMB_SPRING = { damping: 24, stiffness: 360, type: "spring" as const };

function SwitchThumb({
	checked,
	pressed,
}: {
	checked: boolean;
	pressed: boolean;
}) {
	const ref = useRef<HTMLSpanElement>(null);
	const on = checked ? 1 : 0;
	const press = pressed ? 1 : 0;

	const [values] = useState(() => ({
		on: motionValue(on),
		press: motionValue(press),
	}));

	// 仅首次渲染通过 style 写入初始变量，后续由 motion 直接更新 DOM，避免重渲染回写覆盖动画帧。
	const [initialStyle] = useState<CSSProperties>(
		() => ({ "--switch-on": on, "--switch-press": press }) as CSSProperties,
	);

	useEffect(() => {
		const el = ref.current;
		if (!el) return;
		const unsubscribe = (["on", "press"] as const).map((key) =>
			values[key].on("change", (value) => {
				el.style.setProperty(`--switch-${key}`, String(value));
			}),
		);
		return () => {
			for (const stop of unsubscribe) stop();
		};
	}, [values]);

	// 命令式 animate() 不受 MotionConfig 约束，需单独读取系统减少动态效果偏好。
	const reduceMotion = useReducedMotion();
	useEffect(() => {
		const transition = reduceMotion ? { duration: 0 } : THUMB_SPRING;
		const animations = [
			animate(values.on, on, transition),
			animate(values.press, press, transition),
		];
		return () => {
			for (const animation of animations) animation.stop();
		};
	}, [values, on, press, reduceMotion]);

	return (
		<BaseSwitch.Thumb
			render={
				<span className="ui-switch-thumb" ref={ref} style={initialStyle} />
			}
		/>
	);
}

function MenuSwitch({
	checked,
	onCheckedChange,
}: {
	checked: boolean;
	onCheckedChange: (checked: boolean) => void;
}) {
	const [pressed, setPressed] = useState(false);

	return (
		<BaseSwitch.Root
			checked={checked}
			nativeButton
			onCheckedChange={onCheckedChange}
			render={
				<button
					className="ui-switch"
					onClick={(event) => event.stopPropagation()}
					onKeyDown={(event) => {
						if (event.key === " ") setPressed(true);
					}}
					onKeyUp={(event) => {
						if (event.key === " ") setPressed(false);
					}}
					onPointerCancel={() => setPressed(false)}
					onPointerDown={() => setPressed(true)}
					onPointerLeave={() => setPressed(false)}
					onPointerUp={() => setPressed(false)}
					tabIndex={-1}
					type="button"
				/>
			}
		>
			<SwitchThumb checked={checked} pressed={pressed} />
		</BaseSwitch.Root>
	);
}

function DropdownMenuSwitchItem({
	checked,
	children,
	label,
	onCheckedChange,
}: {
	checked: boolean;
	children: ReactNode;
	label: string;
	onCheckedChange: (checked: boolean) => void;
}) {
	return (
		<Menu.Item
			className="ui-dropdown-menu-item"
			closeOnClick={false}
			label={label}
			onClick={(event) => {
				event.preventDefault();
				onCheckedChange(!checked);
			}}
		>
			{children}
			{/* biome-ignore lint/a11y/noStaticElementInteractions: 只拦下开关冒上来的焦点事件，不让菜单把它当成移到了这一项 */}
			<span
				className="ui-dropdown-menu-switch"
				onFocus={(event) => event.stopPropagation()}
			>
				<MenuSwitch checked={checked} onCheckedChange={onCheckedChange} />
			</span>
		</Menu.Item>
	);
}

const itemContent = (
	label: string,
	reserveIconSpace: boolean,
	lead?: ReactNode,
	extra?: ReactNode,
	desc?: string,
) => (
	<DropdownMenuItemContent>
		{(lead || reserveIconSpace) && (
			<DropdownMenuItemIcon>{lead}</DropdownMenuItemIcon>
		)}
		{desc ? (
			<DropdownMenuItemLabelGroup>
				<DropdownMenuItemLabel>{label}</DropdownMenuItemLabel>
				<DropdownMenuItemDesc>{desc}</DropdownMenuItemDesc>
			</DropdownMenuItemLabelGroup>
		) : (
			<DropdownMenuItemLabel>{label}</DropdownMenuItemLabel>
		)}
		{extra !== undefined && (
			<DropdownMenuItemExtra>{extra}</DropdownMenuItemExtra>
		)}
	</DropdownMenuItemContent>
);

const renderItem = (item: MenuItemType, reserveIconSpace: boolean) => (
	<DropdownMenuItem
		danger={item.danger}
		disabled={item.disabled}
		key={item.key}
		label={item.label}
		onClick={item.onClick}
	>
		{itemContent(
			item.label,
			reserveIconSpace,
			item.icon && <Icon icon={item.icon} />,
		)}
	</DropdownMenuItem>
);

const CHECK = <Icon icon={CheckIcon} />;

const renderCheckboxItem = (item: MenuCheckboxItemType) => (
	<Menu.CheckboxItem
		checked={item.checked}
		className="ui-dropdown-menu-item"
		disabled={item.disabled}
		key={item.key}
		label={item.label}
		onCheckedChange={item.onCheckedChange}
	>
		{itemContent(
			item.label,
			true,
			<Menu.CheckboxItemIndicator render={<span />}>
				{CHECK}
			</Menu.CheckboxItemIndicator>,
			item.extra,
		)}
	</Menu.CheckboxItem>
);

const renderRadioGroup = (item: MenuRadioGroupType, index: number) => (
	<Menu.RadioGroup
		key={index}
		onValueChange={(value) => item.onValueChange(value as string)}
		value={item.value}
	>
		{item.label && (
			<Menu.GroupLabel className="ui-dropdown-menu-group-label">
				{item.label}
			</Menu.GroupLabel>
		)}
		{item.options.map((option) => (
			<Menu.RadioItem
				className="ui-dropdown-menu-item"
				closeOnClick={item.closeOnClick}
				disabled={option.disabled}
				key={option.value}
				label={option.label}
				value={option.value}
			>
				{itemContent(
					option.label,
					true,
					<Menu.RadioItemIndicator render={<span />}>
						{CHECK}
					</Menu.RadioItemIndicator>,
					option.extra,
					option.desc,
				)}
			</Menu.RadioItem>
		))}
	</Menu.RadioGroup>
);

const hasAnyIcon = (items: DropdownItem[]): boolean =>
	items.some((item) =>
		item.type === "group"
			? hasAnyIcon(item.children)
			: item.type === "checkbox" ||
				item.type === "radio" ||
				(item.type === undefined && Boolean(item.icon)),
	);

export const renderDropdownMenuItems = (
	items: DropdownItem[],
	{ reserveIconSpace = hasAnyIcon(items) }: { reserveIconSpace?: boolean } = {},
): ReactNode[] =>
	items.map((item, index) => {
		if (item.type === "divider")
			return (
				// biome-ignore lint/suspicious/noArrayIndexKey: 分隔线没有自己的身份，位置就是它的 key
				<Menu.Separator className="ui-dropdown-menu-separator" key={index} />
			);

		if (item.type === "group")
			return (
				// biome-ignore lint/suspicious/noArrayIndexKey: 分组的标签可以重名，位置就是它的 key
				<Menu.Group key={index}>
					<Menu.GroupLabel className="ui-dropdown-menu-group-label">
						{item.label}
					</Menu.GroupLabel>
					{item.children.map((child) => renderItem(child, reserveIconSpace))}
				</Menu.Group>
			);

		if (item.type === "checkbox") return renderCheckboxItem(item);

		if (item.type === "radio") return renderRadioGroup(item, index);

		if (item.type === "switch")
			return (
				<DropdownMenuSwitchItem
					checked={item.checked}
					key={item.key}
					label={item.label}
					onCheckedChange={item.onCheckedChange}
				>
					{itemContent(item.label, reserveIconSpace)}
				</DropdownMenuSwitchItem>
			);

		return renderItem(item, reserveIconSpace);
	});
