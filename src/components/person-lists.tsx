import { Link, useRouter } from "@tanstack/react-router";
import { ListIcon } from "lucide-react";
import type { personLists } from "#/server/sourcing-lists";
import { applyList } from "./sourcing-list-actions";
import { Block } from "./ui/block";
import { Button } from "./ui/button";
import { Icon } from "./ui/icon";
import { confirmModal } from "./ui/modal";
import { Tag } from "./ui/tag";
import { Text } from "./ui/text";
import { TextLink } from "./ui/text-link";

export function PersonLists({
	person,
	data,
	variant = "pane",
	currentTurnId,
	currentListId,
	onRemoveCurrent,
}: {
	variant?: "pane" | "drawer";
	currentTurnId?: string;
	currentListId?: string;
	onRemoveCurrent?: () => Promise<void> | void;
	person: string;
	data?: Awaited<ReturnType<typeof personLists>>;
}) {
	const router = useRouter();
	const updated = () => router.invalidate();
	return (
		<div className="flex flex-col gap-2">
			<div
				className={
					variant === "pane"
						? "flex items-center justify-between gap-2 px-2 py-1"
						: "flex items-center justify-between gap-2"
				}
			>
				<h3 className="flex items-center gap-2">
					{variant === "pane" && (
						<Icon icon={ListIcon} size={16} className="text-fg-tertiary" />
					)}
					<Text size="sm" type="secondary" weight="medium">
						寻访清单
					</Text>
				</h3>
			</div>
			{!data?.members.length && (
				<Text size="sm" type="tertiary">
					尚未加入寻访清单。
				</Text>
			)}
			{data && data.members.length > 0 && (
				<div className="flex flex-wrap gap-2">
					{data.members.map((m) => (
						<Tag
							key={m.id}
							closable
							onClose={() =>
								confirmModal({
									title: `移出「${m.name}」？`,
									content: "此人在该清单中的个人备注也会删除。",
									okText: "移出",
									onOk: async () => {
										if (
											await applyList({ action: "remove", list: m.id, person })
										) {
											if (m.id === currentListId) await onRemoveCurrent?.();
											await updated();
										}
									},
								})
							}
						>
							<TextLink
								render={<Link to="/lists/$listId" params={{ listId: m.id }} />}
							>
								{m.name}
							</TextLink>
						</Tag>
					))}
				</div>
			)}
			{data && data.matches.length > 0 && (
				<Block className="flex flex-col gap-2" variant="outlined" padding={12}>
					<h3>
						<Text size="sm" type="secondary" weight="medium">
							适配的寻访清单
						</Text>
					</h3>
					{data.matches.map((m) => (
						<Block gap={8} padding={12} variant="filled" key={m.listId}>
							<div className="flex items-start justify-between gap-2">
								<TextLink
									render={
										<Link to="/lists/$listId" params={{ listId: m.listId }} />
									}
								>
									{m.listName}
								</TextLink>
								<Tag size="small">
									{m.status === "matched" ? "符合条件" : "初筛命中"}
								</Tag>
							</div>
							<div className="flex items-center gap-2">
								<div className="min-w-0 flex-1">
									{m.labels.length > 0 && (
										<span className="text-fg-secondary text-xs">
											{m.labels.join("、")}
										</span>
									)}
								</div>
								{m.inList ? (
									<Tag size="small" variant="outlined">
										已在清单
									</Tag>
								) : (
									<Button
										size="small"
										onClick={async () => {
											if (
												await applyList({
													action: "add",
													list: m.listId,
													people: [person],
												})
											)
												await updated();
										}}
									>
										加入清单
									</Button>
								)}
								{currentTurnId !== m.turnId && (
									<Button
										size="small"
										render={
											<Link to="/s/$turnId" params={{ turnId: m.turnId }} />
										}
									>
										去搜索确认
									</Button>
								)}
							</div>
						</Block>
					))}
				</Block>
			)}
		</div>
	);
}
