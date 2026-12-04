import { MessagesSquareIcon, XIcon } from "lucide-react";
import type { ReactNode } from "react";
import { ActionIcon } from "#/components/ui/action-icon";
import { NavHeaderTitle } from "#/components/ui/app-layout";
import { Button } from "#/components/ui/button";
import {
	DrawerBackdrop,
	DrawerPopup,
	DrawerPortal,
	DrawerRoot,
	DrawerTitle,
} from "#/components/ui/drawer";
import { PaneHeader } from "./pane-header";

/** 仅在窄屏下挂载：抽屉为模态层，隐藏挂载仍会捕获焦点。 */
export function ConversationDrawer({
	open,
	onOpenChange,
	children,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	children: ReactNode;
}) {
	return (
		<>
			<Button
				icon={MessagesSquareIcon}
				onClick={() => onOpenChange(true)}
				size="small"
			>
				对话
			</Button>
			<DrawerRoot onOpenChange={onOpenChange} open={open}>
				<DrawerPortal>
					<DrawerBackdrop />
					<DrawerPopup width="var(--container-detail)">
						<PaneHeader
							title={
								<DrawerTitle render={<NavHeaderTitle as="h2" />}>
									对话
								</DrawerTitle>
							}
							right={
								<ActionIcon
									icon={XIcon}
									onClick={() => onOpenChange(false)}
									size="header"
									title="关闭对话"
								/>
							}
						/>
						<div className="min-h-0 flex-1">{children}</div>
					</DrawerPopup>
				</DrawerPortal>
			</DrawerRoot>
		</>
	);
}
