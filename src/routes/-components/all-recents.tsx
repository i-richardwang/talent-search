import { AppNavDrawer } from "#/components/ui/app-layout";
import { Button } from "#/components/ui/button";
import { useViewerPermissions } from "#/components/viewer-permissions";
import { historyKey } from "#/kernel/history";
import { useHistory } from "../-lib/history";
import { LoadFailed, RecentItem } from "./recent-item";

export function AllRecentsDrawer({
	open,
	onClose,
	anchored,
}: {
	open: boolean;
	onClose: () => void;
	anchored: boolean;
}) {
	const { page, moreFailed, reload, more } = useHistory();
	const { copilot } = useViewerPermissions();

	return (
		<AppNavDrawer
			anchored={anchored}
			onClose={onClose}
			open={open}
			title={copilot ? "全部记录" : "全部搜索记录"}
		>
			<div className="flex flex-col gap-px px-1 py-px">
				{page === null ? (
					<LoadFailed onRetry={reload} />
				) : (
					<>
						{page.rows.map((record) => (
							<RecentItem key={historyKey(record)} record={record} />
						))}
						{moreFailed ? (
							<LoadFailed onRetry={more} />
						) : (
							page.next !== null && (
								<Button block className="mt-1" onClick={more} type="text">
									加载更多
								</Button>
							)
						)}
						<p className="p-2 text-fg-tertiary text-xs">
							已列出 {page.rows.length} 条，共 {page.total} 条，最近的在前
						</p>
					</>
				)}
			</div>
		</AppNavDrawer>
	);
}
