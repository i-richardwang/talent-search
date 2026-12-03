import { MoreHorizontalIcon, PanelLeftOpenIcon } from "lucide-react";
import type { ReactNode } from "react";
import { ActionIcon } from "#/components/ui/action-icon";
import { NavHeader, NavHeaderTitle } from "#/components/ui/app-layout";
import {
	type DropdownItem,
	DropdownMenuPopup,
	DropdownMenuPortal,
	DropdownMenuPositioner,
	DropdownMenuRoot,
	DropdownMenuTrigger,
	renderDropdownMenuItems,
} from "#/components/ui/dropdown-menu";
import { ToggleNavButton, useNavControl } from "./nav-control";

/**
 * 一屏主栏顶上的页头：标题在左，`right` 放这一屏的动作。左端按导航栏的状态多一个开关：
 * lg 以下打开导航抽屉，lg 以上导航栏收起时展开它。
 */
export function PageHeader({
	title,
	right,
	leadingAction,
}: {
	title: ReactNode;
	right?: ReactNode;
	leadingAction?: ReactNode;
}) {
	const nav = useNavControl();
	const heading = title && (
		<NavHeaderTitle title={typeof title === "string" ? title : undefined}>
			{title}
		</NavHeaderTitle>
	);
	return (
		<NavHeader
			left={
				<>
					{nav && (
						<ActionIcon
							aria-label="打开导航"
							className="lg:hidden"
							icon={PanelLeftOpenIcon}
							onClick={nav.openDrawer}
							size="header"
							title="打开导航"
						/>
					)}
					{nav && !nav.expanded && (
						<ToggleNavButton className="max-lg:hidden" />
					)}
					{leadingAction}
					{heading}
				</>
			}
			right={right}
		/>
	);
}

/**
 * 页头最右边的「…」：放不下或不常用的动作。`narrowOnly` 时只在窄屏出现，宽屏上这些动作
 * 已经一个个摆在页头上。
 */
export function PageHeaderMenu({
	items,
	narrowOnly = false,
}: {
	items: DropdownItem[];
	narrowOnly?: boolean;
}) {
	return (
		<DropdownMenuRoot>
			<DropdownMenuTrigger>
				<ActionIcon
					className={narrowOnly ? "md:hidden" : undefined}
					icon={MoreHorizontalIcon}
					size="header"
					title="更多操作"
				/>
			</DropdownMenuTrigger>
			<DropdownMenuPortal>
				<DropdownMenuPositioner align="end">
					<DropdownMenuPopup>
						{renderDropdownMenuItems(items)}
					</DropdownMenuPopup>
				</DropdownMenuPositioner>
			</DropdownMenuPortal>
		</DropdownMenuRoot>
	);
}
