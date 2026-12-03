import { Link, useRouter } from "@tanstack/react-router";
import { useState } from "react";
import {
	ActionsCell,
	FollowUpCell,
	IntentCell,
	LastTouchedCell,
	NoteCell,
	PersonCell,
	type RosterPerson,
	TouchDialog,
} from "#/components/roster-cells";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "#/components/ui/table";
import { Text } from "#/components/ui/text";
import { roleLine, STATUS_FIELD } from "#/lib/person-status";
import { TablePageLink, TablePager } from "#/routes/-components/table-pager";
import { type FollowUpSearch, followUpSearch } from "../-search";
import type { FollowUpActions, FollowUpsData } from "./follow-ups-board";

/**
 * 我跟进的人：意向、下次跟进、最近联系、在哪些进行中的清单里、最近一条联系备注，
 * 行尾登记联系。跟进人都是自己，不另列一格。
 */
export function FollowUpsTable({
	table,
	search,
	actions,
	pending,
}: {
	table: FollowUpsData["table"];
	search: FollowUpSearch;
	actions: FollowUpActions;
	pending: boolean;
}) {
	const router = useRouter();
	const [contact, setContact] = useState<RosterPerson | null>(null);
	return (
		<>
			<Table
				aria-label={search.view === "owned" ? "我跟进的人" : "待跟进的人"}
				footer={
					table.pages > 1 && (
						<TablePager
							linkTo={(page, state) => (
								<TablePageLink
									{...state}
									search={followUpSearch({ ...search, page })}
									to="/follow-ups"
								/>
							)}
							pending={pending}
							table={table}
							units={{ row: "位", total: "人" }}
						/>
					)
				}
				inert={pending}
				narrow="stack"
			>
				<TableHeader>
					<TableRow>
						<TableHead>候选人</TableHead>
						<TableHead>{STATUS_FIELD.intent}</TableHead>
						<TableHead>{STATUS_FIELD.nextFollowUp}</TableHead>
						<TableHead>{STATUS_FIELD.lastTouched}</TableHead>
						<TableHead>{STATUS_FIELD.lists}</TableHead>
						<TableHead>{STATUS_FIELD.touchNote}</TableHead>
						<TableHead />
					</TableRow>
				</TableHeader>
				<TableBody>
					{table.rows.map((row) => {
						const detail = {
							params: { personId: row.personId },
							resetScroll: false,
							search,
							to: "/follow-ups/$personId",
						} as const;
						return (
							<TableRow
								key={row.personId}
								onActivate={() => void router.navigate(detail)}
							>
								<PersonCell
									link={<Link {...detail} preload={false} />}
									name={row.name}
									role={roleLine(row)}
								/>
								<IntentCell person={row} />
								<FollowUpCell person={row} />
								<LastTouchedCell date={row.lastTouchedAt} />
								<TableCell cellLabel={STATUS_FIELD.lists}>
									<Text
										as="div"
										className="max-w-64"
										ellipsis={{ tooltip: true }}
										type="secondary"
									>
										{row.lists
											.map((list) => `${list.name} · ${list.stage}`)
											.join("、")}
									</Text>
								</TableCell>
								<NoteCell
									label={STATUS_FIELD.touchNote}
									note={row.latestNotes}
								/>
								<ActionsCell contact={() => setContact(row)} person={row} />
							</TableRow>
						);
					})}
				</TableBody>
			</Table>
			{contact && (
				<TouchDialog
					draft={actions.draftTouch}
					onClose={() => setContact(null)}
					person={contact}
				/>
			)}
		</>
	);
}
