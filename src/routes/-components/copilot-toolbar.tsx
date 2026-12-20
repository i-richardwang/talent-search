import {
	CheckIcon,
	ChevronLeftIcon,
	ClockIcon,
	LoaderCircleIcon,
	PanelLeftOpenIcon,
	PanelRightCloseIcon,
	PlusIcon,
} from "lucide-react";
import { useState } from "react";
import { ActionIcon } from "#/components/ui/action-icon";
import { NavHeader } from "#/components/ui/app-layout";
import { Icon } from "#/components/ui/icon";
import { Popover } from "#/components/ui/popover";
import { cn } from "#/kernel/utils";
import type { CopilotSessionSummary } from "#/kernel/workspace-ops";
import { ago } from "../-lib/recent";
import { ToggleNavButton, useNavControl } from "./nav-control";

function sessionAge(updatedAt: string) {
	const ageSeconds = Math.max(0, (Date.now() - Date.parse(updatedAt)) / 1000);
	return ago({ ageSeconds, at: updatedAt });
}

export function CopilotToolbar({
	variant = "panel",
	session,
	sessions,
	hasMessages,
	onSelect,
	onClose,
	onHome,
}: {
	variant?: "panel" | "stage";
	session: CopilotSessionSummary | null;
	sessions: readonly CopilotSessionSummary[];
	hasMessages: boolean;
	onSelect: (id: string | null) => void;
	onClose?: () => void;
	onHome?: () => void;
}) {
	const [historyOpen, setHistoryOpen] = useState(false);
	const nav = useNavControl();
	const title = session?.title || (hasMessages ? "新对话" : "AI 助手");
	const canStartFresh = Boolean(session || hasMessages);

	return (
		<NavHeader
			left={
				<>
					{variant === "stage" && nav && (
						<>
							<ActionIcon
								aria-label="打开导航"
								className="lg:hidden"
								icon={PanelLeftOpenIcon}
								onClick={nav.openDrawer}
								size="header"
								title="打开导航"
							/>
							{!nav.expanded && <ToggleNavButton className="max-lg:hidden" />}
						</>
					)}
					{variant === "stage" && onHome && (
						<ActionIcon
							aria-label="返回主页"
							icon={ChevronLeftIcon}
							onClick={onHome}
							size="header"
							title="返回主页"
						/>
					)}
					<span
						className={cn(
							"truncate font-medium",
							variant === "stage"
								? "ps-1 text-base text-fg"
								: "ps-2 text-fg-secondary text-sm",
						)}
						title={title}
					>
						{title}
					</span>
				</>
			}
			right={
				<>
					<ActionIcon
						disabled={!canStartFresh}
						icon={PlusIcon}
						onClick={() => onSelect(null)}
						size="header"
						title="新对话"
					/>
					{sessions.length > 0 && (
						<Popover
							open={historyOpen}
							onOpenChange={setHistoryOpen}
							placement="bottomRight"
							popupProps={{ "aria-label": "历史对话" }}
							trigger="click"
							width={272}
							content={
								<div className="flex max-h-[50vh] flex-col gap-0.5 overflow-y-auto -m-2 p-1.5">
									<div className="px-2 py-1 font-medium text-fg-tertiary text-xs">
										历史对话
									</div>
									{sessions.map((item) => {
										const active = item.id === session?.id;
										const label = item.title || "新对话";
										return (
											<button
												key={item.id}
												type="button"
												className={cn(
													"flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-start text-sm transition-colors hover:bg-fill-tertiary",
													active && "bg-fill-secondary text-fg",
												)}
												onClick={() => {
													setHistoryOpen(false);
													onSelect(item.id);
												}}
											>
												<span className="inline-flex size-4 shrink-0 items-center justify-center text-fg-secondary">
													{item.running ? (
														<Icon icon={LoaderCircleIcon} size="small" spin />
													) : active ? (
														<Icon icon={CheckIcon} size="small" />
													) : null}
												</span>
												<span className="min-w-0 flex-1 truncate">{label}</span>
												<span className="shrink-0 text-fg-tertiary text-xs tabular-nums">
													{sessionAge(item.updatedAt)}
												</span>
											</button>
										);
									})}
								</div>
							}
						>
							<ActionIcon
								active={historyOpen}
								aria-label="历史对话"
								icon={ClockIcon}
								size="header"
							/>
						</Popover>
					)}
					{variant === "panel" && onClose && (
						<ActionIcon
							icon={PanelRightCloseIcon}
							onClick={onClose}
							size="header"
							title="收起 AI 助手"
							tooltipProps={{ hotkey: "mod+j" }}
						/>
					)}
				</>
			}
		/>
	);
}
