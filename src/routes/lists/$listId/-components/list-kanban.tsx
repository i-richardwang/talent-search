import { useState } from "react";
import { choiceItem } from "#/components/person-status";
import { usePoolPermissions } from "#/components/pool-permissions";
import type { RosterPerson } from "#/components/roster-cells";
import { useListMember } from "#/components/sourcing-list-actions";
import type { DropdownItem } from "#/components/ui/dropdown-menu";
import { KanbanBoard } from "#/components/ui/kanban";
import { STATUS_FIELD } from "#/lib/person-status";
import { MEMBER_STAGES, type MemberStage } from "#/lib/sourcing-list";
import type { ListBoard, ListMember } from "../-lib/list-board";
import type { ListSearch } from "../-lib/list-search";
import { MemberCard } from "./member-card";

/**
 * 清单的看板：一个阶段一列，四列都画出来。能改阶段的人把卡拖到别的列，或者在卡片的「…」里
 * 选一个阶段（键盘和触屏走这里）。换过去先画在新列里，存好后再按服务端的结果重画，结果由
 * `useListMember` 的 toast 说一句。
 */
export function ListKanban({
	board,
	search,
	today,
	onContact,
}: {
	board: ListBoard;
	search: ListSearch;
	today: string;
	onContact?: (person: RosterPerson) => void;
}) {
	const { list, table } = board;
	const { operate } = usePoolPermissions();
	const members = useListMember(list.id);
	const [moving, setMoving] = useState<Record<string, MemberStage>>({});
	const stageOf = (m: ListMember) => moving[m.personId] ?? m.stage;
	const canEdit = list.canEditMembers;

	async function move(m: ListMember, stage: MemberStage) {
		setMoving((current) => ({ ...current, [m.personId]: stage }));
		try {
			await members.changeStage(m, stage);
		} finally {
			setMoving(({ [m.personId]: _, ...rest }) => rest);
		}
	}

	const menu = (m: ListMember): DropdownItem[] => {
		const actions: DropdownItem[] = [
			...(onContact && operate && m.talentType === "外部候选人"
				? [
						{
							key: "contact",
							label: "登记联系",
							onClick: () => onContact(m),
						},
					]
				: []),
			...(list.canRemoveMembers
				? [
						{
							danger: true,
							key: "remove",
							label: "移出清单",
							onClick: () => members.remove(m),
						},
					]
				: []),
		];
		if (!canEdit) return actions;
		const stages = choiceItem({
			label: STATUS_FIELD.stage,
			onChange: (stage) => void move(m, stage),
			options: MEMBER_STAGES,
			value: stageOf(m),
		});
		return actions.length
			? [stages, { type: "divider" }, ...actions]
			: [stages];
	};

	return (
		<KanbanBoard
			canDragItem={() => canEdit}
			columns={MEMBER_STAGES.map((stage) => ({
				droppable: canEdit,
				emptyText: canEdit ? "把人拖到这里" : "没有人",
				items: table.rows.filter((m) => stageOf(m) === stage),
				key: stage,
				label: stage,
			}))}
			getItemId={(m) => m.personId}
			onMoveItem={(m, _from, to) => move(m, to)}
			renderCard={(m) => (
				<MemberCard
					listId={list.id}
					member={m}
					menu={menu(m)}
					search={search}
					today={today}
				/>
			)}
		/>
	);
}
