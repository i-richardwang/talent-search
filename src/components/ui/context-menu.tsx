"use client";

import { ContextMenu as BaseContextMenu } from "@base-ui/react/context-menu";
import type { ReactNode } from "react";
import { DropdownMenuPopup, DropdownMenuPortal } from "./dropdown-menu";

export function ContextMenu({
	menu,
	children,
}: {
	menu: ReactNode;
	children: ReactNode;
}) {
	return (
		<BaseContextMenu.Root>
			<BaseContextMenu.Trigger className="ui-context-menu-trigger">
				{children}
			</BaseContextMenu.Trigger>
			<DropdownMenuPortal>
				<BaseContextMenu.Positioner
					className="ui-dropdown-menu-positioner ui-context-menu-positioner"
					sideOffset={6}
				>
					<DropdownMenuPopup>{menu}</DropdownMenuPopup>
				</BaseContextMenu.Positioner>
			</DropdownMenuPortal>
		</BaseContextMenu.Root>
	);
}
