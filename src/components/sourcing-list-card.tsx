import { Link } from "@tanstack/react-router";
import { ListIcon } from "lucide-react";
import { Block, BlockLink } from "#/components/ui/block";
import { Icon } from "#/components/ui/icon";
import { Tag } from "#/components/ui/tag";
import { Text } from "#/components/ui/text";
import type { ListVisibility } from "#/kernel/sourcing-list";

export function SourcingListCard({
	list,
}: {
	list: {
		id: string;
		name: string;
		visibility: ListVisibility;
	};
}) {
	return (
		<Block clickable padding={16} variant="outlined">
			<div className="flex min-w-0 items-center gap-2">
				<Icon className="text-fg-tertiary" icon={ListIcon} size="small" />
				<BlockLink
					className="min-w-0 flex-1"
					render={<Link params={{ listId: list.id }} to="/lists/$listId" />}
				>
					<Text ellipsis size="sm" weight="medium">
						{list.name}
					</Text>
				</BlockLink>
				{list.visibility === "org" && <Tag size="small">组织共享</Tag>}
			</div>
		</Block>
	);
}
