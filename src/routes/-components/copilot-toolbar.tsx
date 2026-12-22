import {
	ChevronLeftIcon,
	ClockIcon,
	PanelLeftOpenIcon,
	PanelRightCloseIcon,
	PlusIcon,
	SparklesIcon,
} from "lucide-react";
import { useState } from "react";
import { ActionIcon } from "#/components/ui/action-icon";
import { NavHeader, NavHeaderTitle } from "#/components/ui/app-layout";
import { NavItem } from "#/components/ui/nav-item";
import { Popover } from "#/components/ui/popover";
import { Text } from "#/components/ui/text";
import type { RecentSession } from "#/kernel/history";
import type { CopilotSessionSummary } from "#/kernel/workspace-ops";
import { useHistory } from "../-lib/history";
import { ago } from "../-lib/recent";
import { ToggleNavButton, useNavControl } from "./nav-control";

/** 助手的页眉。stage 是首页居中展开的对话，带导航开关和返回；panel 是停靠在右侧的侧栏。 */
export function CopilotToolbar({
	variant = "panel",
	session,
	hasMessages,
	onNew,
	onSelect,
	onClose,
	onHome,
}: {
	variant?: "panel" | "stage";
	session: CopilotSessionSummary | null;
	hasMessages: boolean;
	onNew: () => void;
	onSelect: (session: RecentSession) => void;
	onClose?: () => void;
	onHome?: () => void;
}) {
	const [historyOpen, setHistoryOpen] = useState(false);
	const nav = useNavControl();
	const { page } = useHistory();
	const sessions =
		page?.rows.filter((record) => record.kind === "session") ?? [];
	const title = session?.title || (hasMessages ? "新对话" : "AI 助手");
	const stage = variant === "stage";

	return (
		<NavHeader
			left={
				<>
					{stage && nav && (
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
					{stage && onHome && (
						<ActionIcon
							icon={ChevronLeftIcon}
							onClick={onHome}
							size="header"
							title="返回首页"
						/>
					)}
					<NavHeaderTitle
						as="h2"
						className={stage ? "ps-1" : "ps-2"}
						title={title}
					>
						{title}
					</NavHeaderTitle>
				</>
			}
			right={
				<>
					<ActionIcon
						disabled={!session && !hasMessages}
						icon={PlusIcon}
						onClick={onNew}
						size="header"
						title="新对话"
					/>
					{sessions.length > 0 && (
						<Popover
							content={
								<div className="-m-1 flex max-h-[50vh] flex-col gap-0.5 overflow-y-auto">
									<Text className="px-2 py-1" size="xs" type="tertiary">
										历史对话
									</Text>
									{sessions.map((item) => (
										<NavItem
											active={item.sessionId === session?.id}
											extra={<span title={item.at}>{ago(item)}</span>}
											icon={SparklesIcon}
											iconSize="small"
											key={item.sessionId}
											loading={item.running}
											render={
												<button
													type="button"
													onClick={() => {
														setHistoryOpen(false);
														onSelect(item);
													}}
												/>
											}
										>
											{item.title || "新对话"}
										</NavItem>
									))}
								</div>
							}
							onOpenChange={setHistoryOpen}
							open={historyOpen}
							placement="bottomRight"
							popupProps={{ "aria-label": "历史对话" }}
							trigger="click"
							width={288}
						>
							<ActionIcon
								active={historyOpen}
								aria-label="历史对话"
								icon={ClockIcon}
								size="header"
							/>
						</Popover>
					)}
					{!stage && onClose && (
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
