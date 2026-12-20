import {
	MoreHorizontalIcon,
	PanelLeftOpenIcon,
	PanelRightCloseIcon,
	SparklesIcon,
} from "lucide-react";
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
import { useViewerPermissions } from "#/components/viewer-permissions";
import { useWorkspaceContext } from "#/components/workspace-context";
import { ToggleNavButton, useNavControl } from "./nav-control";

export function PageHeader({
	title,
	right,
	leadingAction,
	hideAssistant = false,
}: {
	title: ReactNode;
	right?: ReactNode;
	leadingAction?: ReactNode;
	hideAssistant?: boolean;
}) {
	const nav = useNavControl();
	const { copilot } = useViewerPermissions();
	const workspace = useWorkspaceContext();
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
			right={
				copilot &&
				!hideAssistant &&
				workspace &&
				!(workspace.copilotOpen && nav?.canDockAssistant) ? (
					<>
						{right}
						<ActionIcon
							active={workspace.copilotOpen}
							aria-pressed={workspace.copilotOpen}
							icon={workspace.copilotOpen ? PanelRightCloseIcon : SparklesIcon}
							title="AI 助手"
							size="header"
							tooltipProps={{ hotkey: "mod+j" }}
							onClick={() => workspace.setCopilotOpen(!workspace.copilotOpen)}
						/>
					</>
				) : (
					right
				)
			}
		/>
	);
}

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
