import {
	Link,
	useLocation,
	useMatch,
	useNavigate,
	useParams,
} from "@tanstack/react-router";
import {
	EllipsisIcon,
	LinkIcon,
	SparklesIcon,
	TrashIcon,
	TriangleAlertIcon,
} from "lucide-react";
import { type ComponentProps, use } from "react";
import type { RecentSearch } from "#/capabilities/search/turn-store";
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
import type { CopilotSessionSummary } from "#/kernel/workspace-ops";
import { deleteRecent } from "#/surfaces/rpc/search-functions";
import { deleteCopilotSession } from "#/surfaces/rpc/workspace-functions";
import type { HistoryItem } from "../-lib/recent";
import { recentLabel } from "../-lib/recent";
import { useRecents } from "../-lib/recents";
import { SEARCH_MODE_ICON } from "./mode-select";
import { InDrawer } from "./nav-control";

export const recentIcon = (record: Pick<RecentSearch, "status" | "title">) =>
	record.status === "failed"
		? TriangleAlertIcon
		: SEARCH_MODE_ICON[record.title === null ? "keyword" : "conversation"];

function useRemoveRecent() {
	const { reload } = useRecents();
	const navigate = useNavigate();
	const { turnId: current } = useParams({ strict: false });

	async function remove(record: RecentSearch) {
		try {
			const gone = await deleteRecent({ data: { turnId: record.turnId } });
			if (current && gone.includes(current)) await navigate({ to: "/" });
			await reload();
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
}: ComponentProps<"button"> & { session: CopilotSessionSummary }) {
	const workspace = useWorkspaceContext();
	const closeDrawer = use(InDrawer);
	const navigate = useNavigate();
	return (
		<button
			{...props}
			type="button"
			onClick={() => {
				closeDrawer?.();
				if (session.latestTurnId) {
					workspace?.openSession(session.id);
					void navigate({
						to: "/s/$turnId",
						params: { turnId: session.latestTurnId },
						search: {},
					});
					return;
				}
				workspace?.selectSession(session.id);
				void navigate({
					to: "/",
					search: { chat: session.id },
				});
			}}
		/>
	);
}

export function RecentItem({ record }: { record: HistoryItem }) {
	// 列表记录以链尾 turnId 标识，与当前搜索链末尾比较以高亮正在查看的链
	const searchMatch = useMatch({
		from: "/s/$turnId",
		select: (match) => ({
			latest: match.loaderData?.thread.at(-1)?.id,
			root: match.loaderData?.thread[0]?.id,
		}),
		shouldThrow: false,
	});
	const latest = searchMatch?.latest;
	const root = searchMatch?.root;
	const { pathname, searchStr } = useLocation();
	const homeChat =
		pathname === "/" ? new URLSearchParams(searchStr).get("chat") : null;
	const remove = useRemoveRecent();
	const workspace = useWorkspaceContext();
	const { reload } = useRecents();
	const session = "id" in record ? record : null;
	const turnId = "id" in record ? record.latestTurnId : record.turnId;
	const label = "id" in record ? record.title || "新对话" : recentLabel(record);
	const removeSession = (item: CopilotSessionSummary) =>
		confirmModal({
			title: "删除对话",
			content: `删除「${label}」的对话记录后无法恢复，已生成的搜索名单仍可查看。`,
			okText: "删除",
			onOk: async () => {
				try {
					await deleteCopilotSession({ data: { sessionId: item.id } });
					if (workspace?.activeSessionId === item.id)
						workspace.selectSession(null);
					if (homeChat === item.id) void navigateToHome();
					workspace?.invalidateSessions();
					await reload();
				} catch {
					toast.error("没能删除对话，请稍后再试");
				}
			},
		});
	const navigate = useNavigate();
	const navigateToHome = () => navigate({ to: "/", search: {} });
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
			onClick: () => ("id" in record ? removeSession(record) : remove(record)),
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
						? homeChat === session.id ||
							(Boolean(latest) &&
								workspace?.activeSessionId === session.id &&
								(session.latestTurnId === latest ||
									(root !== undefined && session.searchRootIds.includes(root))))
						: turnId === latest
				}
				icon={"id" in record ? SparklesIcon : recentIcon(record)}
				iconSize="small"
				loading={"id" in record ? record.running : record.status === "working"}
				render={
					"id" in record ? (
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
