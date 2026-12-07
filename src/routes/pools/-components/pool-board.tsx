import { useNavigate } from "@tanstack/react-router";
import { FolderOpenIcon } from "lucide-react";
import { type ReactNode, useState } from "react";
import { ResumeUpload } from "#/components/resume-upload";
import { Empty } from "#/components/ui/empty";
import { ScrollArea } from "#/components/ui/scroll-area";
import { useViewerPermissions } from "#/components/viewer-permissions";
import type { Decision } from "#/ingestion/decision";
import type { Touch } from "#/ingestion/touch";
import type { OrgNode } from "#/lib/org";
import type { TouchTakeover } from "#/lib/talent-pool";
import { poolSearch } from "#/routes/-lib/pool-search";
import type { loadPoolBoard } from "#/server/talent-functions";
import { defaultUploadPool, poolView } from "../-lib/pool-view";
import { PoolHeader } from "./pool-header";
import { PoolImports } from "./pool-imports";
import { PoolMembers } from "./pool-members";
import { PoolNav } from "./pool-nav";
import { PoolSettings } from "./pool-settings";
import { ResumeDrop } from "./resume-drop";

export type PoolBoardData = Awaited<ReturnType<typeof loadPoolBoard>>;

export type PoolActions = {
	draftTouch: (person: string, text: string, today: string) => Promise<Touch>;
	recordTouch: (
		person: string,
		touch: Touch,
		takeover?: TouchTakeover,
	) => Promise<void>;
	decide: (id: string, choice: Decision | "retry") => Promise<void>;
	upload: (poolId: string, file: File, touch: Touch | null) => Promise<void>;
	savePool: (input: {
		id?: string;
		name: string;
		org: string | null;
	}) => Promise<void>;
	orgs: () => Promise<OrgNode[]>;
	loadAssignees: (
		poolId: string | null,
	) => Promise<{ id: string; name: string }[]>;
	assignOwners: (
		people: string[],
		toUserId: string | null,
	) => Promise<{ updated: number; skipped: number }>;
	refresh: () => Promise<void> | void;
};

type Dialog = "upload" | "settings" | "new-pool";

export function PoolBoard({
	board,
	actions,
	pending = false,
	target,
	today,
	children,
}: {
	board: PoolBoardData;
	actions: PoolActions;
	pending?: boolean;
	target?: ReturnType<typeof poolSearch>;
	today: string;
	children?: ReactNode;
}) {
	const { abilities } = useViewerPermissions();
	const navigate = useNavigate({ from: "/pools" });
	const [dialog, setDialog] = useState<Dialog | null>(null);
	const [navOpen, setNavOpen] = useState(false);
	const view = poolView(board, target);
	const uploadPool = view.pool ?? defaultUploadPool(board.pools);
	const imports = view.tab === "imports";
	function showImports() {
		// 已在全部导入第一页时 URL 不变、不会触发导航刷新，改为手动刷新。
		if (imports && view.page === 1 && !view.q && !view.pendingOnly)
			return void actions.refresh();
		void navigate({ search: poolSearch({ tab: "imports" }) });
	}
	const emptyPool =
		board.list.tab === "members" &&
		board.list.table.total === 0 &&
		!view.q &&
		!view.owner &&
		!view.intent &&
		!view.follow;
	const title = imports ? "导入与确认" : (view.pool?.name ?? "全部候选人");

	return (
		<ResumeDrop
			className="flex min-h-0 flex-1 overflow-hidden"
			onShowImports={showImports}
			onUploaded={actions.refresh}
			pool={abilities["pool:operate"] ? (uploadPool ?? null) : null}
			upload={(poolId, file) => actions.upload(poolId, file, null)}
		>
			<PoolNav
				drawer={{ onClose: () => setNavOpen(false), open: navOpen }}
				onNewPool={
					abilities["pool:manage"] ? () => setDialog("new-pool") : undefined
				}
				pendingImports={board.pendingImports}
				pools={board.pools}
				view={view}
			/>
			<div className="flex min-h-0 min-w-0 flex-1 flex-col">
				<PoolHeader
					onOpenNav={() => setNavOpen(true)}
					onSettings={
						abilities["pool:manage"] && view.pool
							? () => setDialog("settings")
							: undefined
					}
					onUpload={
						abilities["pool:operate"] && uploadPool && !emptyPool
							? () => setDialog("upload")
							: undefined
					}
					searchPool={view.pool?.name}
					title={title}
				/>
				<ScrollArea className="min-h-0 flex-1">
					<main
						className="flex w-full flex-col gap-4 px-6 pt-5 pb-24"
						id="main"
						tabIndex={-1}
					>
						{!board.pools.length ? (
							<Empty
								description="请管理员新建一个人才池，或调整你的数据范围。"
								icon={FolderOpenIcon}
								size="large"
								title="你还看不到任何人才池"
							/>
						) : board.list.tab === "members" ? (
							<PoolMembers
								actions={actions}
								board={board}
								members={board.list}
								onUpload={
									abilities["pool:operate"]
										? () => setDialog("upload")
										: undefined
								}
								pending={pending}
								today={today}
								view={view}
							/>
						) : (
							<PoolImports
								actions={actions}
								board={board}
								imports={board.list}
								pending={pending}
								view={view}
							/>
						)}
					</main>
				</ScrollArea>
			</div>

			{dialog === "upload" && uploadPool && (
				<ResumeUpload
					afterClose={(uploaded) => {
						setDialog(null);
						if (uploaded) showImports();
					}}
					onUpload={actions.upload}
					options={view.pool ? undefined : [...board.pools]}
					refreshImports={actions.refresh}
					selected={uploadPool}
				/>
			)}
			{dialog !== null && dialog !== "upload" && (
				<PoolSettings
					afterClose={() => setDialog(null)}
					loadOrgs={actions.orgs}
					onSave={actions.savePool}
					selected={dialog === "settings" ? view.pool : undefined}
				/>
			)}
			{children}
		</ResumeDrop>
	);
}
