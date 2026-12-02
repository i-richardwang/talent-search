import { PanelLeftOpenIcon } from "lucide-react";
import type { ReactNode } from "react";
import { ActionIcon } from "#/components/ui/action-icon";
import { NavHeader, NavHeaderTitle } from "#/components/ui/app-layout";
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
