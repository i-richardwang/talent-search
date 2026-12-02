import { ListChecksIcon, MessageSquareTextIcon } from "lucide-react";
import { type ReactNode, useState } from "react";
import { dots } from "#/lib/format";
import type { InterviewEntry, PersonDetail } from "#/search/result";
import type { TouchEntry } from "#/server/person-touches";
import type { ResumeSource } from "#/server/resume-files";
import type { PersonListData } from "#/server/sourcing-lists";
import { interviewOutcomeColor, PersonInterviews } from "./person-interviews";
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
	interviews = [],
	touches,
	sources,
	lists,
	career,
	currentTurnIds,
	currentListId,
	onRemoveCurrent,
}: {
	person: PersonDetail["person"];
	interviews?: readonly InterviewEntry[];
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
	const fileCount = sources.filter((s) => s.has_file).length;
	const sourcesTabLabel = fileCount
		? `简历原件 · ${fileCount}`
		: sourceCount
			? `档案来源 · ${sourceCount}`
			: "简历原件";
	const listCount = lists?.members.length;
	const items = [
		{ key: "career", label: "履历" },
		...(interviews.length
			? [{ key: "interviews", label: `面试记录 · ${interviews.length}` }]
			: []),
		...(external || touches.length
			? [{ key: "touches", label: `联系记录 · ${touches.length}` }]
			: []),
		...(external || sourceCount
			? [
					{
						key: "sources",
						label: sourcesTabLabel,
					},
				]
			: []),
		{ key: "lists", label: listCount ? `寻访清单 · ${listCount}` : "寻访清单" },
	];
	const active = items.some((item) => item.key === tab) ? tab : "career";
	const latestTouch = touches[0];
	const latestInterview = interviews[0];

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
					{latestInterview && (
						<Block clickable gap={4} padding={12} variant="filled">
							<div className="flex flex-wrap items-center justify-between gap-2">
								<BlockLink
									className="inline-flex min-w-0 items-center gap-1.5 border-0 bg-transparent p-0 text-fg-secondary text-xs"
									render={
										<button
											onClick={() => setTab("interviews")}
											type="button"
										/>
									}
								>
									<Icon icon={ListChecksIcon} size={13} />
									<span className="truncate">
										最近面试 ·{" "}
										{dots(
											latestInterview.jobTitle || "历史流程",
											latestInterview.targetLevel,
										)}
									</span>
								</BlockLink>
								<div className="flex shrink-0 items-center gap-1.5">
									{latestInterview.outcome ? (
										<Tag
											color={interviewOutcomeColor(latestInterview.outcome)}
											size="small"
										>
											{latestInterview.outcome}
											{latestInterview.outcomeReason
												? `（${latestInterview.outcomeReason}）`
												: ""}
										</Tag>
									) : (
										latestInterview.outcomeReason && (
											<Text size="xs" type="secondary">
												{latestInterview.outcomeReason}
											</Text>
										)
									)}
									<Text size="xs" type="tertiary">
										查看全部 ({interviews.length})
									</Text>
								</div>
							</div>
						</Block>
					)}
					{career}
				</div>
			)}
			{active === "interviews" && <PersonInterviews items={interviews} />}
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
