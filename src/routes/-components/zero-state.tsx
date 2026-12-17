import {
	GitMergeIcon,
	ListChecksIcon,
	type LucideIcon,
	SplitIcon,
	ThumbsUpIcon,
} from "lucide-react";
import { type ReactNode, useRef } from "react";
import type { SearchMode } from "#/capabilities/search/turn-store";
import { KeywordBar } from "#/components/keyword-bar";
import { QueryBar, type QueryBarHandle } from "#/components/query-bar";
import { Alert } from "#/components/ui/alert";
import { GroupBlock, GroupBlockItem } from "#/components/ui/group-block";
import type { QueryInput } from "#/kernel/search/spec";

/** 首页起步示例：须确保可命中人才库且不包含不支持的条件（如地点、年龄）。 */
const EXAMPLES: { text: string; teaches: string; icon: LucideIcon }[] = [
	{
		icon: ListChecksIcon,
		teaches: "一句话里写几样要求，找的是样样都满足的人",
		text: "做过线下渠道运营、带过团队的人",
	},
	{
		icon: GitMergeIcon,
		teaches: "「都做过」：两段经历都要有",
		text: "算法和后端都做过的",
	},
	{
		icon: ThumbsUpIcon,
		teaches: "「最好」是加分项：没带过团队的也在名单上，排在后面",
		text: "做过增长，最好带过团队",
	},
	{
		icon: SplitIcon,
		teaches: "「或者」：做过其中一样就行",
		text: "做过风控或者反欺诈的",
	},
];

type ZeroStateParts = { input: ReactNode; starters: ReactNode };

export function ZeroState({
	assistant = false,
	mode,
	modeSelect,
	onQuery,
	error,
	layout = (parts) => (
		<>
			{parts.input}
			{parts.starters}
		</>
	),
}: {
	assistant?: boolean;
	mode: SearchMode;
	modeSelect?: ReactNode;
	onQuery: (input: QueryInput) => boolean | Promise<boolean>;
	error: string | null;
	layout?: (parts: ZeroStateParts) => ReactNode;
}) {
	const bar = useRef<QueryBarHandle>(null);
	const errorAlert = error && <Alert title={error} type="error" />;

	if (mode === "keyword")
		return layout({
			input: (
				<div className="flex flex-col gap-2">
					<KeywordBar
						autoFocus
						left={modeSelect}
						onSearch={(conditions) =>
							onQuery({ kind: "spec", spec: { conditions } })
						}
						size="large"
					/>
					{errorAlert}
				</div>
			),
			starters: null,
		});

	return layout({
		input: (
			<div className="flex flex-col gap-2">
				<QueryBar
					autoFocus
					left={modeSelect}
					onQuery={onQuery}
					placeholder={
						assistant
							? "描述你要找的人，或告诉我想做的事"
							: "描述你要找的人，例如：做过推荐算法、带过团队"
					}
					ref={bar}
					size="large"
				/>
				{errorAlert}
			</div>
		),
		starters: (
			<GroupBlock
				className="px-3 py-2"
				description="点一条填进输入框，改成你要找的人再发送"
				title="可以这样描述"
			>
				{EXAMPLES.map((example) => (
					<GroupBlockItem
						description={example.teaches}
						icon={example.icon}
						key={example.text}
						onClick={() => bar.current?.fill(example.text)}
						render={<button type="button" />}
						title={example.text}
						variant="prose"
					/>
				))}
			</GroupBlock>
		),
	});
}
