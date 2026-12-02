import { Link } from "@tanstack/react-router";
import { ChevronRightIcon, ListIcon, UsersIcon } from "lucide-react";
import { Block, BlockLink } from "#/components/ui/block";
import { Icon } from "#/components/ui/icon";
import { Progress } from "#/components/ui/progress";
import { Tag } from "#/components/ui/tag";
import { Text } from "#/components/ui/text";

type SourcingListCardData = {
	id: string;
	name: string;
	description?: string | null;
	members: number;
	inProgress: number;
	dueFollow: number;
	active?: boolean;
};

/** 首页与寻访清单页共用的项目卡片：统一展示名称、规模、推进进度条与待办热度。 */
export function SourcingListCard({ list }: { list: SourcingListCardData }) {
	const active = list.active ?? true;
	return (
		<Block
			className="group justify-between"
			clickable
			gap={12}
			padding={16}
			variant="outlined"
		>
			<div className="flex flex-col gap-1">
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
				{list.description && (
					<p className="line-clamp-1 text-fg-secondary text-xs">
						{list.description}
					</p>
				)}
			</div>

			<div className="flex flex-col gap-2">
				{active && (
					<Progress
						aria-label={`${list.name}推进进度`}
						max={Math.max(1, list.members)}
						value={list.inProgress}
					/>
				)}
				<div className="flex flex-wrap items-center justify-between gap-2 text-xs">
					<div className="flex items-center gap-1.5 tabular-nums">
						{active && list.dueFollow > 0 && (
							<Tag color="warning" size="small">
								{list.dueFollow} 待跟进
							</Tag>
						)}
						{active && list.inProgress > 0 && (
							<Tag color="info" size="small">
								{list.inProgress} 推进中
							</Tag>
						)}
						{(!active || (list.dueFollow === 0 && list.inProgress === 0)) && (
							<Text size="xs" type="tertiary">
								{!active
									? "已归档"
									: list.members > 0
										? "暂无待跟进"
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
			</div>
		</Block>
	);
}
