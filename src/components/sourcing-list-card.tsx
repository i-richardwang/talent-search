import { Link } from "@tanstack/react-router";
import { ChevronRightIcon, ListIcon, UsersIcon } from "lucide-react";
import { Block, BlockLink } from "#/components/ui/block";
import { Icon } from "#/components/ui/icon";
import { Tag } from "#/components/ui/tag";
import { Text } from "#/components/ui/text";
import { orgName } from "#/lib/org";
import type { ListVisibility } from "#/lib/sourcing-list";

type SourcingListCardData = {
	id: string;
	name: string;
	description?: string | null;
	members: number;
	pending: number;
	inProgress: number;
	advanced: number;
	dueFollow: number;
	visibility: ListVisibility;
	orgPath?: string | null;
	ownerName?: string;
	active?: boolean;
};

/**
 * 首页与寻访清单页共用的项目卡片：名称、共享范围、规模，以及按阶段直接写出的人数。
 * 「暂不考虑」不进任何一项，所以不画进度比例，免得评估完的清单看起来只做了一半。
 */
export function SourcingListCard({ list }: { list: SourcingListCardData }) {
	const active = list.active ?? true;
	const shared = list.visibility === "org";
	const sharedOrg = list.orgPath ? orgName(list.orgPath) : "";
	const counts = active
		? [
				{ n: list.dueFollow, label: "待跟进", color: "warning" as const },
				{ n: list.pending, label: "待评估", color: undefined },
				{ n: list.inProgress, label: "跟进中", color: "info" as const },
				{ n: list.advanced, label: "已推进", color: "success" as const },
			].filter((c) => c.n > 0)
		: [];

	return (
		<Block
			className="group justify-between"
			clickable
			gap={12}
			padding={16}
			variant="outlined"
		>
			<div className="flex flex-col gap-1.5">
				<div className="flex items-start justify-between gap-2">
					<span className="flex min-w-0 items-center gap-2">
						<Icon
							className="shrink-0 text-fg-tertiary transition-colors group-hover:text-fg"
							icon={ListIcon}
							size={15}
						/>
						<BlockLink
							className="min-w-0 truncate font-medium text-fg text-sm"
							render={<Link params={{ listId: list.id }} to="/lists/$listId" />}
						>
							{list.name}
						</BlockLink>
					</span>
					<span className="inline-flex shrink-0 items-center gap-1 text-fg-tertiary text-xs tabular-nums">
						<Icon icon={UsersIcon} size={12} />
						{list.members} 人
					</span>
				</div>
				{shared && (
					<div className="flex flex-wrap items-center gap-1.5 text-xs">
						<Tag size="small" variant="filled">
							{sharedOrg ? `组织共享 · ${sharedOrg}` : "组织共享"}
						</Tag>
						{list.ownerName && (
							<Text size="xs" type="tertiary">
								由 {list.ownerName} 创建
							</Text>
						)}
					</div>
				)}
				{list.description && (
					<p className="line-clamp-1 text-fg-secondary text-xs">
						{list.description}
					</p>
				)}
			</div>

			<div className="flex flex-wrap items-center justify-between gap-2 text-xs">
				<div className="flex flex-wrap items-center gap-1.5 tabular-nums">
					{counts.map((c) => (
						<Tag color={c.color} key={c.label} size="small">
							{c.n} {c.label}
						</Tag>
					))}
					{!counts.length && (
						<Text size="xs" type="tertiary">
							{!active
								? "已归档"
								: list.members > 0
									? "全部暂不考虑"
									: "待加入候选人"}
						</Text>
					)}
				</div>
				<Icon
					className="text-fg-tertiary opacity-0 transition-opacity group-hover:opacity-100"
					icon={ChevronRightIcon}
					size={14}
				/>
			</div>
		</Block>
	);
}
