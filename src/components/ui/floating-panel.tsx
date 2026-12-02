"use client";

import { ChevronDownIcon, ChevronUpIcon, XIcon } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "#/lib/utils";
import { ActionIcon } from "./action-icon";

export function FloatingPanel({
	title,
	children,
	footer,
	collapsed = false,
	onToggleCollapse,
	onClose,
	className,
}: {
	title: ReactNode;
	children?: ReactNode;
	footer?: ReactNode;
	collapsed?: boolean;
	onToggleCollapse?: () => void;
	onClose?: () => void;
	className?: string;
}) {
	return (
		<aside
			aria-label={typeof title === "string" ? title : "浮动面板"}
			className={cn(
				"ui-floating-panel",
				collapsed && "ui-floating-panel-collapsed",
				className,
			)}
		>
			<div className="ui-floating-panel-header">
				<div className="ui-floating-panel-title">{title}</div>
				<div className="ui-floating-panel-actions">
					{onToggleCollapse && (
						<ActionIcon
							icon={collapsed ? ChevronUpIcon : ChevronDownIcon}
							onClick={onToggleCollapse}
							size="small"
							title={collapsed ? "展开" : "收起"}
						/>
					)}
					{onClose && (
						<ActionIcon
							icon={XIcon}
							onClick={onClose}
							size="small"
							title="关闭面板"
						/>
					)}
				</div>
			</div>
			{!collapsed && children != null && (
				<div className="ui-floating-panel-body">{children}</div>
			)}
			{!collapsed && footer != null && (
				<div className="ui-floating-panel-footer">{footer}</div>
			)}
		</aside>
	);
}
