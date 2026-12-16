import { DetailDrawer } from "#/components/detail-drawer";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "#/components/ui/table";
import { AUDIT_LABEL } from "#/kernel/audit";
import { pageParam } from "#/kernel/paging";
import type { AuditPeople } from "#/platform/audit/audit";
import { TablePageLink, TablePager } from "../../-components/table-pager";
import type { AuditSearch } from "../-search";

export function AuditPeopleDrawer({
	eventId,
	event: { action, people },
	search,
	close,
}: {
	eventId: string;
	event: AuditPeople;
	search: AuditSearch;
	close: () => void;
}) {
	return (
		<DetailDrawer
			close={close}
			title={`${AUDIT_LABEL[action]} · ${people.total} 人`}
		>
			<Table
				footer={
					people.pages > 1 && (
						<TablePager
							table={people}
							units={{ row: "人", total: "人" }}
							linkTo={(page, state) => (
								<TablePageLink
									{...state}
									to="/audit/$eventId"
									params={{ eventId }}
									search={{ ...search, members: pageParam(page) }}
								/>
							)}
						/>
					)
				}
			>
				<TableHeader>
					<TableRow>
						<TableHead>姓名</TableHead>
						<TableHead>工号</TableHead>
						<TableHead>人才编号</TableHead>
					</TableRow>
				</TableHeader>
				<TableBody>
					{people.rows.map((p) => (
						<TableRow key={p.personId}>
							<TableCell>{p.name ?? "—"}</TableCell>
							<TableCell>{p.empId || "—"}</TableCell>
							<TableCell>{p.personId}</TableCell>
						</TableRow>
					))}
				</TableBody>
			</Table>
		</DetailDrawer>
	);
}
