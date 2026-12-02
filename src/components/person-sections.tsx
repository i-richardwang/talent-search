import { MessageSquareTextIcon } from "lucide-react";
import { type ReactNode, useState } from "react";
import type { PersonDetail } from "#/search/result";
import type { TouchEntry } from "#/server/person-touches";
import type { ResumeSource } from "#/server/resume-files";
import type { PersonListData } from "#/server/sourcing-lists";
import { PersonLists } from "./person-lists";
import {
	PersonTouches,
	type TouchEditor,
	touchIntentColor,
} from "./person-touches";
import { usePoolPermissions } from "./pool-permissions";
import { ResumeSources } from "./resume-sources";
import { Block, BlockLink } from "./ui/block";
import { Icon } from "./ui/icon";
import { Tabs } from "./ui/tabs";
import { Tag } from "./ui/tag";
import { Text } from "./ui/text";

export function PersonSections({
	person,
	touches,
	sources,
	lists,
	career,
	currentTurnIds,
	currentListId,
	onRemoveCurrent,
}: {
	person: PersonDetail["person"];
	touches: TouchEntry[];
	sources: ResumeSource[];
	lists?: PersonListData;
	career: ReactNode;
	currentTurnIds?: readonly string[];
	currentListId?: string;
	onRemoveCurrent?: () => Promise<void> | void;
}) {
	const { operate } = usePoolPermissions();
	const external = person.talentType === "外部候选人";
	const [tab, setTab] = useState("career");
	const [editor, setEditor] = useState<TouchEditor>(null);
	const sourceCount = sources.length;
	const listCount = lists?.members.length;
	const items = [
		{ key: "career", label: "履历" },
		...(external || touches.length
			? [{ key: "touches", label: `联系记录 · ${touches.length}` }]
			: []),
		...(external || sourceCount
			? [
					{
						key: "sources",
						label: sourceCount ? `简历原件 · ${sourceCount}` : "简历原件",
					},
				]
			: []),
		{ key: "lists", label: listCount ? `寻访清单 · ${listCount}` : "寻访清单" },
	];
	const active = items.some((item) => item.key === tab) ? tab : "career";
	const latestTouch = touches[0];

	return (
		<div className="flex min-w-0 flex-col gap-4">
			<Tabs items={items} activeKey={active} onChange={setTab} />
			{active === "career" && (
				<div className="flex min-w-0 flex-col gap-4">
					{latestTouch && (
						<Block clickable gap={8} padding={12} variant="filled">
							<div className="flex flex-wrap items-center justify-between gap-2">
								<BlockLink
									className="inline-flex items-center gap-1.5 border-0 bg-transparent p-0 text-fg-secondary text-xs"
									render={
										<button onClick={() => setTab("touches")} type="button" />
									}
								>
									<Icon icon={MessageSquareTextIcon} size={13} />
									<span>
										最新联系 ·{" "}
										{latestTouch.touch.touched ?? latestTouch.created}
									</span>
									{latestTouch.author && <span>· {latestTouch.author}</span>}
								</BlockLink>
								<div className="flex items-center gap-1.5">
									{latestTouch.touch.intent && (
										<Tag
											color={touchIntentColor(latestTouch.touch.intent)}
											size="small"
										>
											{latestTouch.touch.intent}
										</Tag>
									)}
									<Text size="xs" type="tertiary">
										查看全部 ({touches.length})
									</Text>
								</div>
							</div>
							{latestTouch.touch.notes && (
								<p className="line-clamp-2 text-fg text-xs leading-relaxed">
									{latestTouch.touch.notes}
								</p>
							)}
						</Block>
					)}
					{career}
				</div>
			)}
			{active === "sources" && (
				<ResumeSources items={sources} personId={person.personId} />
			)}
			{active === "lists" && (
				<PersonLists
					currentTurnIds={currentTurnIds}
					currentListId={currentListId}
					onRemoveCurrent={onRemoveCurrent}
					data={lists}
					person={person.personId}
				/>
			)}
			{(active === "touches" || editor !== null) && (
				<div hidden={active !== "touches"}>
					<PersonTouches
						person={person}
						items={touches}
						editor={operate && external ? editor : null}
						edit={setEditor}
					/>
				</div>
			)}
		</div>
	);
}
