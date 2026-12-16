import { Link } from "@tanstack/react-router";
import { UserRoundIcon } from "lucide-react";
import { FollowUpDate } from "#/components/person-status";
import { MoreMenu } from "#/components/roster-cells";
import type { DropdownItem } from "#/components/ui/dropdown-menu";
import { Icon } from "#/components/ui/icon";
import { KanbanCard, KanbanCardLink } from "#/components/ui/kanban";
import { Text } from "#/components/ui/text";
import { useViewerPermissions } from "#/components/viewer-permissions";
import { roleLine } from "#/kernel/person-status";
import type { ListMember } from "../-lib/list-board";
import type { ListSearch } from "../-lib/list-search";

export function MemberCard({
	listId,
	member: m,
	search,
	today,
	menu,
}: {
	listId: string;
	member: ListMember;
	search: ListSearch;
	today: string;
	menu: DropdownItem[];
}) {
	const { viewerId } = useViewerPermissions();
	const others = Boolean(m.ownerId && m.ownerId !== viewerId);
	return (
		<KanbanCard
			extra={menu.length > 0 && <MoreMenu items={menu} name={m.name} />}
		>
			<KanbanCardLink
				render={
					<Link
						draggable={false}
						params={{ listId, personId: m.personId }}
						preload={false}
						resetScroll={false}
						search={search}
						to="/lists/$listId/$personId"
					/>
				}
			>
				{m.name}
			</KanbanCardLink>
			<Text ellipsis size="xs" type="secondary">
				{roleLine(m) || " "}
			</Text>
			<Text as="div" ellipsis size="xs" type="secondary">
				<span className="inline-flex items-center gap-2">
					<FollowUpDate date={m.nextFollowUpAt} today={today} />
					{others && (
						<span className="inline-flex items-center gap-1">
							<Icon icon={UserRoundIcon} size="small" />
							{m.ownerName}
						</span>
					)}
					{" "}
				</span>
			</Text>
		</KanbanCard>
	);
}
