"use client";

import { Collapsible as BaseCollapsible } from "@base-ui/react/collapsible";
import {
	CheckIcon,
	ChevronDownIcon,
	LoaderCircleIcon,
	TriangleAlertIcon,
	XIcon,
} from "lucide-react";
import { type ReactNode, useId, useState } from "react";
import { ActionIcon } from "./action-icon";
import { Icon } from "./icon";

export type TaskDockStatus = "running" | "success" | "error";

const STATUS_ICON = {
	error: <Icon className="text-error" icon={TriangleAlertIcon} size={16} />,
	running: (
		<Icon className="text-fg-tertiary" icon={LoaderCircleIcon} size={16} spin />
	),
	success: <Icon className="text-success" icon={CheckIcon} size={16} />,
} satisfies Record<TaskDockStatus, ReactNode>;

export function TaskDock({
	"aria-label": ariaLabel,
	action,
	children,
	description,
	onDismiss,
	status,
	title,
}: {
	"aria-label": string;
	action?: ReactNode;
	children: ReactNode;
	description?: ReactNode;
	onDismiss: () => void;
	status: TaskDockStatus;
	title: ReactNode;
}) {
	const [expanded, setExpanded] = useState(true);
	const listId = useId();
	return (
		<section aria-label={ariaLabel} className="ui-task-dock">
			{/* biome-ignore lint/a11y/useKeyWithClickEvents: 点头部任意处收起是指针的便利，键盘用右边的箭头。 */}
			{/* biome-ignore lint/a11y/noStaticElementInteractions: 同上 */}
			<div
				className="ui-task-dock-head"
				data-expanded={expanded || undefined}
				onClick={() => setExpanded(!expanded)}
			>
				{STATUS_ICON[status]}
				<div aria-live="polite" className="ui-task-dock-summary">
					<span className="ui-task-dock-title">{title}</span>
					{description != null && (
						<span className="ui-task-dock-description">{description}</span>
					)}
				</div>
				{/* biome-ignore lint/a11y/useKeyWithClickEvents: 只挡住冒泡到头部的点击，里面是按钮。 */}
				{/* biome-ignore lint/a11y/noStaticElementInteractions: 同上 */}
				<div
					className="ui-task-dock-actions"
					onClick={(event) => event.stopPropagation()}
				>
					{action}
					<ActionIcon
						aria-controls={expanded ? listId : undefined}
						aria-expanded={expanded}
						className="ui-task-dock-chevron"
						icon={ChevronDownIcon}
						onClick={() => setExpanded(!expanded)}
						size="small"
						title={expanded ? "收起" : "展开"}
					/>
					{status !== "running" && (
						<ActionIcon
							icon={XIcon}
							onClick={onDismiss}
							size="small"
							title="关闭"
						/>
					)}
				</div>
			</div>
			<BaseCollapsible.Root open={expanded}>
				<BaseCollapsible.Panel className="ui-collapsible-panel" id={listId}>
					<ul className="ui-task-dock-list">{children}</ul>
				</BaseCollapsible.Panel>
			</BaseCollapsible.Root>
		</section>
	);
}

export function TaskDockItem({
	detail,
	error = false,
	title,
}: {
	detail: string;
	error?: boolean;
	title: string;
}) {
	return (
		<li className="ui-task-dock-item">
			<span className="ui-task-dock-item-title" title={title}>
				{title}
			</span>
			<span
				className="ui-task-dock-item-detail"
				data-error={error || undefined}
			>
				{detail}
			</span>
		</li>
	);
}
