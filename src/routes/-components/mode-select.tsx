import { useNavigate } from "@tanstack/react-router";
import {
	type LucideIcon,
	MessageSquareTextIcon,
	SparklesIcon,
	TextSearchIcon,
} from "lucide-react";
import type { SearchMode } from "#/capabilities/search/turn-store";
import { ChatInputAction } from "#/components/ui/chat-input";
import { ChoiceMenu, type ChoiceMenuOption } from "#/components/ui/choice-menu";

export const SEARCH_MODE_ICON: Record<SearchMode, LucideIcon> = {
	conversation: MessageSquareTextIcon,
	keyword: TextSearchIcon,
};

const MODES: Record<SearchMode, ChoiceMenuOption<SearchMode>> = {
	conversation: {
		desc: "用一句话描述要找的人",
		icon: SEARCH_MODE_ICON.conversation,
		label: "AI 搜索",
		value: "conversation",
	},
	keyword: {
		desc: "按经历、公司、学校逐项搜",
		icon: SEARCH_MODE_ICON.keyword,
		label: "关键词搜索",
		value: "keyword",
	},
};

export function ModeSelect({
	mode,
	assistant = false,
}: {
	mode: SearchMode;
	assistant?: boolean;
}) {
	const modes = assistant
		? {
				...MODES,
				conversation: {
					...MODES.conversation,
					icon: SparklesIcon,
					label: "AI 助手",
					desc: "找人、查资料或整理操作",
				},
			}
		: MODES;
	const navigate = useNavigate();
	const current = modes[mode];
	return (
		<ChoiceMenu
			onValueChange={(next) =>
				void navigate({
					search: { mode: next === "keyword" ? "keyword" : undefined },
					to: "/",
				})
			}
			options={Object.values(modes)}
			value={mode}
		>
			<ChatInputAction
				aria-label={`搜索方式：${current.label}`}
				chevron
				icon={current.icon}
				variant="mode"
			>
				{current.label}
			</ChatInputAction>
		</ChoiceMenu>
	);
}
