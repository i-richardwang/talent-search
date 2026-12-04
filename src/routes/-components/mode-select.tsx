import { useNavigate } from "@tanstack/react-router";
import {
	type LucideIcon,
	MessageSquareTextIcon,
	TextSearchIcon,
} from "lucide-react";
import { ChatInputAction } from "#/components/ui/chat-input";
import { ChoiceMenu, type ChoiceMenuOption } from "#/components/ui/choice-menu";
import type { SearchMode } from "#/server/turn";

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
	pool,
}: {
	mode: SearchMode;
	pool?: string;
}) {
	const navigate = useNavigate();
	const current = MODES[mode];
	return (
		<ChoiceMenu
			onValueChange={(next) =>
				void navigate({
					search: { mode: next === "keyword" ? "keyword" : undefined, pool },
					to: "/",
				})
			}
			options={Object.values(MODES)}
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
