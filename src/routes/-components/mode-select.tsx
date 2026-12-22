import { useNavigate } from "@tanstack/react-router";
import {
	type LucideIcon,
	MessageSquareTextIcon,
	SparklesIcon,
	TextSearchIcon,
} from "lucide-react";
import { ChatInputAction } from "#/components/ui/chat-input";
import { ChoiceMenu, type ChoiceMenuOption } from "#/components/ui/choice-menu";

/** 怎么写这次的要求：说一句话，或逐项填关键词。只是两种写法，写出来的是同一种搜索。 */
export type Composer = "sentence" | "keyword";

export const COMPOSER_ICON: Record<Composer, LucideIcon> = {
	sentence: MessageSquareTextIcon,
	keyword: TextSearchIcon,
};

const COMPOSERS: Record<Composer, ChoiceMenuOption<Composer>> = {
	sentence: {
		desc: "用一句话描述要找的人",
		icon: COMPOSER_ICON.sentence,
		label: "AI 搜索",
		value: "sentence",
	},
	keyword: {
		desc: "按经历、公司、学校逐项搜",
		icon: COMPOSER_ICON.keyword,
		label: "关键词搜索",
		value: "keyword",
	},
};

export function ModeSelect({
	composer,
	assistant = false,
}: {
	composer: Composer;
	assistant?: boolean;
}) {
	const composers = assistant
		? {
				...COMPOSERS,
				sentence: {
					...COMPOSERS.sentence,
					icon: SparklesIcon,
					label: "AI 助手",
					desc: "找人、查资料或整理操作",
				},
			}
		: COMPOSERS;
	const navigate = useNavigate();
	const current = composers[composer];
	return (
		<ChoiceMenu
			onValueChange={(next) =>
				void navigate({
					search: { mode: next === "keyword" ? "keyword" : undefined },
					to: "/",
				})
			}
			options={Object.values(composers)}
			value={composer}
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
