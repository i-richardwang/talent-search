import { Link, useMatch, useNavigate, useParams } from "@tanstack/react-router";
import {
	EllipsisIcon,
	LinkIcon,
	SparklesIcon,
	TrashIcon,
	TriangleAlertIcon,
} from "lucide-react";
import { type ComponentProps, use } from "react";
import { ActionIcon } from "#/components/ui/action-icon";
import { Button } from "#/components/ui/button";
import { ContextMenu } from "#/components/ui/context-menu";
import { copyText } from "#/components/ui/copy-text";
import {
	type DropdownItem,
	DropdownMenuPopup,
	DropdownMenuPortal,
	DropdownMenuPositioner,
	DropdownMenuRoot,
	DropdownMenuTrigger,
	renderDropdownMenuItems,
} from "#/components/ui/dropdown-menu";
import { Icon } from "#/components/ui/icon";
import { confirmModal } from "#/components/ui/modal";
import { NavItem } from "#/components/ui/nav-item";
import { toast } from "#/components/ui/toast";
import { useViewerPermissions } from "#/components/viewer-permissions";
import { useWorkspaceContext } from "#/components/workspace-context";
import {
	type HistoryItem,
	historyWorking,
	type RecentSession,
} from "#/kernel/history";
import type { RecentSearch } from "#/kernel/search/turn";
import { deleteRecent } from "#/surfaces/rpc/search-functions";
import { deleteCopilotSession } from "#/surfaces/rpc/workspace-functions";
import { useHistory } from "../-lib/history";
import { useHomeChat, useOpenSession } from "../-lib/home-chat";
import { recentLabel } from "../-lib/recent";
import { COMPOSER_ICON } from "./mode-select";
import { InDrawer } from "./nav-control";

export const recentIcon = (record: Pick<RecentSearch, "status" | "title">) =>
	record.status === "failed"
		? TriangleAlertIcon
		: COMPOSER_ICON[record.title === null ? "keyword" : "sentence"];

function useRemoveRecent() {
	const { changed } = useHistory();
	const navigate = useNavigate();
	const { turnId: current } = useParams({ strict: false });

	async function remove(record: RecentSearch) {
		try {
			const gone = await deleteRecent({ data: { turnId: record.turnId } });
			if (current && gone.includes(current)) await navigate({ to: "/" });
			await changed();
		} catch {
			toast.error({
				actions: [{ label: "重试", onClick: () => void remove(record) }],
				description: recentLabel(record),
				title: "没能删除这条搜索记录",
			});
		}
	}

	return (record: RecentSearch) =>
		confirmModal({
			content: `「${recentLabel(record)}」这次搜索的全部记录都会删除，删除后无法恢复。`,
			okText: "删除",
			onOk: () => remove(record),
			title: "删除搜索记录",
		});
}

async function copyLink(turnId: string) {
	try {
		await copyText(new URL(`/s/${turnId}`, location.origin).toString());
		toast.success("已复制链接");
	} catch {
		toast.error("没能复制链接");
	}
}

export function HistoryLink({
	session,
	...props
}: ComponentProps<"button"> & { session: RecentSession }) {
	const closeDrawer = use(InDrawer);
	const openSession = useOpenSession();
	return (
		<button
			{...props}
			type="button"
			onClick={() => {
				closeDrawer?.();
				void openSession(session);
			}}
		/>
	);
}

export function RecentItem({ record }: { record: HistoryItem }) {
	// 列表记录以链尾 turnId 标识，与当前搜索链末尾比较以高亮正在查看的链
	const latest = useMatch({
		from: "/s/$turnId",
		select: (match) => match.loaderData?.thread.at(-1)?.id,
		shouldThrow: false,
	});
	const remove = useRemoveRecent();
	const workspace = useWorkspaceContext();
	const { changed } = useHistory();
	const navigate = useNavigate();
	const homeChat = useHomeChat();
	const session = record.kind === "session" ? record : null;
	const turnId =
		record.kind === "session" ? record.latestTurnId : record.turnId;
	const label =
		record.kind === "session" ? record.title || "新对话" : recentLabel(record);
	const removeSession = ({ sessionId }: RecentSession) =>
		confirmModal({
			title: "删除对话",
			content: `删除「${label}」的对话记录后无法恢复，已生成的搜索名单仍可查看。`,
			okText: "删除",
			onOk: async () => {
				try {
					await deleteCopilotSession({ data: { sessionId } });
					if (workspace?.activeSessionId === sessionId)
						workspace.selectSession(null);
					if (homeChat === sessionId) void navigate({ to: "/", search: {} });
					await changed(sessionId);
				} catch {
					toast.error("没能删除对话，请稍后再试");
				}
			},
		});
	const items: DropdownItem[] = [
		...(turnId
			? [
					{
						icon: LinkIcon,
						key: "copy",
						label: "复制链接",
						onClick: () => void copyLink(turnId),
					},
				]
			: []),
		{
			danger: true,
			icon: TrashIcon,
			key: "delete",
			label: "删除",
			onClick: () =>
				record.kind === "session" ? removeSession(record) : remove(record),
		},
	];
	return (
		<ContextMenu menu={renderDropdownMenuItems(items)}>
			<NavItem
				actions={
					<DropdownMenuRoot>
						<DropdownMenuTrigger>
							<ActionIcon
								aria-label={`「${label}」的更多操作`}
								icon={EllipsisIcon}
								size="small"
							/>
						</DropdownMenuTrigger>
						<DropdownMenuPortal>
							<DropdownMenuPositioner>
								<DropdownMenuPopup>
									{renderDropdownMenuItems(items)}
								</DropdownMenuPopup>
							</DropdownMenuPositioner>
						</DropdownMenuPortal>
					</DropdownMenuRoot>
				}
				active={
					session
						? // 只在正看着这段对话时点亮：首页展开着它，或名单页开着它搜出的名单。
							homeChat === session.sessionId ||
							(workspace?.activeSessionId === session.sessionId &&
								session.latestTurnId === latest)
						: turnId === latest
				}
				icon={record.kind === "session" ? SparklesIcon : recentIcon(record)}
				iconSize="small"
				loading={historyWorking(record)}
				render={
					record.kind === "session" ? (
						<HistoryLink session={record} />
					) : (
						<Link params={{ turnId: record.turnId }} to="/s/$turnId" />
					)
				}
			>
				{label}
			</NavItem>
		</ContextMenu>
	);
}

export function LoadFailed({ onRetry }: { onRetry: () => unknown }) {
	const { copilot } = useViewerPermissions();
	return (
		<div className="flex items-center justify-center gap-2 py-2">
			<Icon
				className="text-fg-tertiary"
				icon={TriangleAlertIcon}
				size="small"
			/>
			<span className="text-fg-secondary text-sm">
				{copilot ? "没能加载最近记录" : "没能加载最近搜索"}
			</span>
			<Button onClick={onRetry} size="small" type="text">
				重试
			</Button>
		</div>
	);
}
