import { PanelRightCloseIcon, PlusIcon } from "lucide-react";
import { ActionIcon } from "#/components/ui/action-icon";
import { NavHeader } from "#/components/ui/app-layout";
import type { CopilotSessionSummary } from "#/kernel/workspace-ops";

export function CopilotToolbar({
	session,
	onSelect,
	onClose,
}: {
	session: CopilotSessionSummary | null;
	onSelect: (id: string | null) => void;
	onClose: () => void;
}) {
	const title = session?.title || "新对话";
	return (
		<NavHeader
			className="border-b border-border-secondary"
			left={
				<span className="truncate ps-2 font-medium text-fg" title={title}>
					{title}
				</span>
			}
			right={
				<>
					<ActionIcon
						size="header"
						title="新对话"
						icon={PlusIcon}
						onClick={() => onSelect(null)}
					/>
					<ActionIcon
						size="header"
						title="收起 AI 助手"
						icon={PanelRightCloseIcon}
						tooltipProps={{ hotkey: "mod+j" }}
						onClick={onClose}
					/>
				</>
			}
		/>
	);
}
