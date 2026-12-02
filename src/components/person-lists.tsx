import { Link, useRouter } from "@tanstack/react-router";
import { XIcon } from "lucide-react";
import type { PersonListData } from "#/server/sourcing-lists";
import { memberStageColor } from "./candidate-status";
import { applyList } from "./sourcing-list-actions";
import { ActionIcon } from "./ui/action-icon";
import { Block } from "./ui/block";
import { Button } from "./ui/button";
import { confirmModal } from "./ui/modal";
import { Tag } from "./ui/tag";
import { Text } from "./ui/text";
import { TextLink } from "./ui/text-link";

export function PersonLists({
	person,
	data,
	currentTurnIds,
	currentListId,
	onRemoveCurrent,
}: {
	currentTurnIds?: readonly string[];
	currentListId?: string;
	onRemoveCurrent?: () => Promise<void> | void;
	person: string;
	data?: PersonListData;
}) {
	const router = useRouter();
	return (
		<div className="flex min-w-0 flex-col gap-3">
			{data?.members.length ? (
				<div className="flex flex-col gap-1.5">
					{data.members.map((m) => (
						<div
							className="flex items-center justify-between gap-2 rounded-sm bg-fill-tertiary/60 px-2.5 py-1.5"
							key={m.id}
						>
							<div className="flex min-w-0 flex-wrap items-center gap-1.5">
								<TextLink
									className="break-all text-sm"
									render={
										<Link to="/lists/$listId" params={{ listId: m.id }} />
									}
								>
									{m.name}
								</TextLink>
								<Tag
									color={memberStageColor(m.stage)}
									size="small"
									variant="filled"
								>
									{m.stage}
								</Tag>
								{m.visibility === "org" && (
									<Tag size="small" variant="filled">
										共享
									</Tag>
								)}
							</div>
							{m.canRemove && (
								<ActionIcon
									icon={XIcon}
									onClick={() =>
										confirmModal({
											title: `移出「${m.name}」？`,
											content: "此人在该清单中的个人备注也会删除。",
											okText: "移出",
											onOk: async () => {
												if (
													await applyList({
														action: "remove",
														list: m.id,
														person,
													})
												) {
													if (m.id === currentListId) await onRemoveCurrent?.();
													await router.invalidate();
												}
											},
										})
									}
									size="small"
									title={`移出「${m.name}」`}
								/>
							)}
						</div>
					))}
				</div>
			) : (
				<Text size="sm" type="tertiary">
					尚未加入寻访清单。
				</Text>
			)}
			{data && (
				<PersonListMatches
					currentTurnIds={currentTurnIds}
					matches={data.matches}
					person={person}
				/>
			)}
		</div>
	);
}

export function PersonListMatches({
	person,
	matches,
	currentTurnIds,
	compact = false,
}: {
	person: string;
	matches: PersonListData["matches"];
	currentTurnIds?: readonly string[];
	compact?: boolean;
}) {
	const router = useRouter();
	if (!matches.length) return null;
	return (
		<Block
			className="min-w-0 bg-container-secondary"
			gap={8}
			paddingBlock={10}
			paddingInline={12}
			variant="filled"
		>
			<p className="font-medium text-fg-secondary text-xs">
				适配的寻访清单 · {matches.length}
			</p>
			{matches.map((m) => (
				<div key={m.listId} className="flex flex-col gap-1">
					<div className="flex flex-wrap items-center gap-x-2 gap-y-1">
						<div className="me-auto flex min-w-0 flex-wrap items-center gap-1.5">
							<TextLink
								className="break-all text-sm"
								render={
									<Link to="/lists/$listId" params={{ listId: m.listId }} />
								}
							>
								{m.listName}
							</TextLink>
							<Tag size="small" variant="filled">
								{m.status === "matched" ? "符合条件" : "初筛命中"}
							</Tag>
						</div>
						{m.inList ? (
							<Tag size="small" variant="filled">
								已在清单
							</Tag>
						) : (
							<Button
								size="small"
								type="fill"
								onClick={async () => {
									if (
										await applyList({
											action: "add",
											list: m.listId,
											people: [person],
										})
									)
										await router.invalidate();
								}}
							>
								加入清单
							</Button>
						)}
						{!currentTurnIds?.includes(m.turnId) && (
							<TextLink
								className="text-xs"
								render={<Link to="/s/$turnId" params={{ turnId: m.turnId }} />}
							>
								去搜索确认
							</TextLink>
						)}
					</div>
					{!compact && m.labels.length > 0 && (
						<span className="text-fg-secondary text-xs">
							{m.labels.join("、")}
						</span>
					)}
				</div>
			))}
		</Block>
	);
}
