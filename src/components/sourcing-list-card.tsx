import { Link } from "@tanstack/react-router";
import { ListIcon } from "lucide-react";
import { Block, BlockLink } from "#/components/ui/block";
import { Icon } from "#/components/ui/icon";
import { Tag } from "#/components/ui/tag";
import { Text } from "#/components/ui/text";
import type { ListVisibility } from "#/lib/sourcing-list";

/**
 * 首页和寻访清单页共用的清单卡片，一行定高：名字，组织共享的清单多一个「组织共享」。
 * 整张卡是通往清单的链接。
 */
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
