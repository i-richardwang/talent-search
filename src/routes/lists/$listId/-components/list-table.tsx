import { Link, useRouter } from "@tanstack/react-router";
import { BulkAssign } from "#/components/person-owner";
import {
	ActionsCell,
	FollowUpCell,
	NoteCell,
	OwnerCell,
	PersonCell,
	type RosterPerson,
	SelectCell,
	SelectHead,
	StageCell,
	useRowSelection,
} from "#/components/roster-cells";
import { useListMember } from "#/components/sourcing-list-actions";
import type { DropdownItem } from "#/components/ui/dropdown-menu";
import {
	Table,
	TableBody,
	TableHead,
	TableHeader,
	TableRow,
} from "#/components/ui/table";
import { Toolbar } from "#/components/ui/toolbar";
import { useViewerPermissions } from "#/components/viewer-permissions";
import { usePublishSelection } from "#/components/workspace-context";
import { roleLine, STATUS_FIELD } from "#/kernel/person-status";
import { TablePageLink, TablePager } from "#/routes/-components/table-pager";
import { loadAssignees, setPersonOwner } from "#/surfaces/rpc/talent-functions";
import type { ListBoard, ListMember } from "../-lib/list-board";
import type { ListSearch } from "../-lib/list-search";

export function ListTable({
	board,
	search,
	external,
	onContact,
}: {
	board: ListBoard;
	search: ListSearch;
	external: boolean;
	onContact?: (person: RosterPerson) => void;
}) {
	const router = useRouter();
	const { abilities } = useViewerPermissions();
	const { list, table } = board;
	const members = useListMember(list.id);
	const selectable = abilities["pool:operate"] && external;
	const selection = useRowSelection(
		JSON.stringify(search),
		table.rows.map((m) => m.personId),
	);
	const picked = table.rows.filter((m) =>
		selection.picked.includes(m.personId),
	);
	usePublishSelection(picked);
	const detail = (personId: string) =>
		({
			params: { listId: list.id, personId },
			resetScroll: false,
			search,
			to: "/lists/$listId/$personId",
		}) as const;
	const more = (m: ListMember): DropdownItem[] | undefined =>
		list.canRemoveMembers
			? [
					{
						danger: true,
						key: "remove",
						label: "移出清单",
						onClick: () => members.remove(m),
					},
				]
			: undefined;

	return (
		<>
			<Table
				aria-label="清单里的人"
				footer={
					table.pages > 1 && (
						<TablePager
							linkTo={(page, state) => (
								<TablePageLink
									{...state}
									params={{ listId: list.id }}
									search={{ ...search, page }}
									to="/lists/$listId"
								/>
							)}
							table={table}
							units={{ row: "位", total: "人" }}
						/>
					)
				}
				narrow="stack"
			>
				<TableHeader>
					<TableRow>
						{selectable && (
							<SelectHead
								ids={table.rows.map((m) => m.personId)}
								onChange={selection.select}
								picked={selection.picked}
							/>
						)}
						<TableHead>人员</TableHead>
						<TableHead>{STATUS_FIELD.stage}</TableHead>
						{external && <TableHead>{STATUS_FIELD.nextFollowUp}</TableHead>}
						{external && <TableHead>{STATUS_FIELD.owner}</TableHead>}
						<TableHead>{STATUS_FIELD.memberNote}</TableHead>
						{((external && onContact) || list.canRemoveMembers) && (
							<TableHead />
						)}
					</TableRow>
				</TableHeader>
				<TableBody>
					{table.rows.map((m) => {
						const checked = selection.picked.includes(m.personId);
						return (
							<TableRow
								data-state={checked ? "selected" : undefined}
								key={m.personId}
								onActivate={() => void router.navigate(detail(m.personId))}
							>
								{selectable && (
									<SelectCell
										checked={checked}
										name={m.name}
										onChange={(next) => selection.toggle(m.personId, next)}
									/>
								)}
								<PersonCell
									link={<Link {...detail(m.personId)} preload={false} />}
									name={m.name}
									role={roleLine(m)}
								/>
								<StageCell
									onChange={
										list.canEditMembers
											? (stage) => members.changeStage(m, stage)
											: undefined
									}
									stage={m.stage}
								/>
								{external && <FollowUpCell person={m} />}
								{external && <OwnerCell person={m} />}
								<NoteCell
									editor={m.updatedByName}
									label={STATUS_FIELD.memberNote}
									note={m.note}
								/>
								{((external && onContact) || list.canRemoveMembers) && (
									<ActionsCell
										contact={
											external && onContact ? () => onContact(m) : undefined
										}
										more={more(m)}
										person={m}
									/>
								)}
							</TableRow>
						);
					})}
				</TableBody>
			</Table>
			{picked.length > 0 && (
				<Toolbar
					aria-label="勾选的人"
					count={picked.length}
					onClear={() => selection.select([])}
				>
					<BulkAssign
						assign={async (people, toUserId) => {
							const result = await setPersonOwner({
								data: { action: "assign", people, toUserId },
							});
							await router.invalidate();
							return result;
						}}
						loadAssignees={() => loadAssignees()}
						onAssigned={() => selection.select([])}
						people={picked}
					/>
				</Toolbar>
			)}
		</>
	);
}
