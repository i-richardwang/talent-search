import { Link, useRouter } from "@tanstack/react-router";
import { InfoIcon, XIcon } from "lucide-react";
import { dots } from "#/lib/format";
import { STATUS_FIELD } from "#/lib/person-status";
import type { PersonListData } from "#/server/sourcing-lists";
import { StageSelect, StageTag } from "./person-status";
import { applyList, useListMember } from "./sourcing-list-actions";
import { ActionIcon } from "./ui/action-icon";
import { Block } from "./ui/block";
import { Button } from "./ui/button";
import { Descriptions, DescriptionsItem } from "./ui/descriptions";
import { EditableText } from "./ui/editable-text";
import { Empty } from "./ui/empty";
import { Icon } from "./ui/icon";
import { List, ListItem } from "./ui/list";
import { confirmModal } from "./ui/modal";
import { Tag } from "./ui/tag";
import { Text } from "./ui/text";
import { TextLink } from "./ui/text-link";
import { Tooltip } from "./ui/tooltip";

type Membership = PersonListData["members"][number];

/** 清单备注的长度上限，和库里的约束一致。 */
const NOTE_MAX = 500;

/**
 * 从清单打开时概要下面多的一块：这个人在这份清单里的阶段和清单备注。谁最近改的只在气泡里。
 */
export function ListScene({
	listId,
	member,
	canEdit,
	person,
}: {
	listId: string;
	member: Membership;
	/** 能改这份清单的成员：进行中的清单的创建人、管理员和非只读的协作者。 */
	canEdit: boolean;
	person: { personId: string; name: string };
}) {
	const { changeNote, changeStage } = useListMember(listId);
	return (
		<Block
			as="section"
			aria-label="这份清单里"
			gap={4}
			padding={12}
			variant="outlined"
		>
			<div className="flex items-center gap-1">
				<Text size="sm" type="secondary" weight="medium">
					这份清单里
				</Text>
				{member.updatedByName && (
					<Tooltip title={`最近由 ${member.updatedByName} 修改`}>
						<Icon
							aria-label={`最近由 ${member.updatedByName} 修改`}
							className="text-fg-tertiary"
							icon={InfoIcon}
							size="small"
						/>
					</Tooltip>
				)}
			</div>
			<Descriptions>
				<DescriptionsItem label={STATUS_FIELD.stage}>
					<StageSelect
						onChange={
							canEdit ? (stage) => changeStage(person, stage) : undefined
						}
						stage={member.stage}
					/>
				</DescriptionsItem>
				<DescriptionsItem label={STATUS_FIELD.memberNote}>
					{canEdit ? (
						<EditableText
							aria-label={STATUS_FIELD.memberNote}
							maxLength={NOTE_MAX}
							multiline
							onChangeEnd={(note) => changeNote(person, note)}
							placeholder="添加备注"
							value={member.note}
						/>
					) : (
						member.note || <Text type="tertiary">没有备注</Text>
					)}
				</DescriptionsItem>
			</Descriptions>
		</Block>
	);
}

/**
 * 寻访清单页签：这个人在哪些清单里，以及关联的搜索找到了他、他还不在里面的清单。从清单打开时
 * 那一份已经在概要下面，这里只列别的。加入别的清单用页头的「加入清单」。
 */
export function PersonLists({
	person,
	data,
	currentTurnIds,
	currentListId,
}: {
	person: string;
	data: PersonListData;
	/** 从搜索打开时那条搜索的每一轮：推荐来自这条搜索时不给「去搜索里确认」。 */
	currentTurnIds?: readonly string[];
	currentListId?: string;
}) {
	const router = useRouter();
	const members = data.members.filter((m) => m.id !== currentListId);
	const matches = data.matches.filter((m) => !m.inList);
	if (!members.length && !matches.length)
		return (
			<Empty
				description="用页头的「加入清单」把这个人放进一份寻访清单。"
				title={currentListId ? "不在别的寻访清单里" : "还没加入寻访清单"}
			/>
		);
	return (
		<div className="flex min-w-0 flex-col gap-4">
			{members.length > 0 && (
				<List aria-label="所在的寻访清单">
					{members.map((m) => (
						<ListItem
							description={
								<span className="flex flex-wrap items-center gap-1.5">
									<StageTag stage={m.stage} />
									{m.visibility === "org" && <Tag size="small">组织共享</Tag>}
								</span>
							}
							extra={m.canRemove && <RemoveFromList list={m} person={person} />}
							key={m.id}
							title={<ListLink id={m.id} name={m.name} />}
						/>
					))}
				</List>
			)}
			{matches.length > 0 && (
				<section aria-label="可以加入的清单" className="flex flex-col gap-2">
					<Text size="sm" type="secondary" weight="medium">
						可以加入的清单
					</Text>
					<List>
						{matches.map((m) => (
							<ListItem
								description={
									<span className="flex flex-wrap items-center gap-x-2 gap-y-1">
										<span>
											{dots(
												m.status === "matched"
													? "符合清单的搜索条件"
													: "可能符合清单的搜索条件",
												m.labels.join("、"),
											)}
										</span>
										{!currentTurnIds?.includes(m.turnId) && (
											<TextLink
												render={
													<Link params={{ turnId: m.turnId }} to="/s/$turnId" />
												}
											>
												去搜索里确认
											</TextLink>
										)}
									</span>
								}
								extra={
									<Button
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
										size="small"
									>
										加入清单
									</Button>
								}
								key={m.listId}
								title={<ListLink id={m.listId} name={m.listName} />}
							/>
						))}
					</List>
				</section>
			)}
		</div>
	);
}

function ListLink({ id, name }: { id: string; name: string }) {
	return (
		<TextLink render={<Link params={{ listId: id }} to="/lists/$listId" />}>
			{name}
		</TextLink>
	);
}

function RemoveFromList({
	list,
	person,
}: {
	list: Membership;
	person: string;
}) {
	const router = useRouter();
	return (
		<ActionIcon
			icon={XIcon}
			onClick={() =>
				confirmModal({
					title: `从「${list.name}」移出？`,
					content: "这个人在这份清单里的阶段和备注会一起删掉，不能恢复。",
					okText: "移出",
					onOk: async () => {
						if (await applyList({ action: "remove", list: list.id, person }))
							await router.invalidate();
					},
				})
			}
			size="small"
			title={`移出「${list.name}」`}
		/>
	);
}
