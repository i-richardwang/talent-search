import { useNavigate } from "@tanstack/react-router";
import { UploadIcon } from "lucide-react";
import { type ReactNode, useState } from "react";
import type { Decision } from "#/capabilities/ingestion/decision";
import { ResumeUpload } from "#/components/resume-upload";
import { Button } from "#/components/ui/button";
import { Tabs } from "#/components/ui/tabs";
import { Text } from "#/components/ui/text";
import { useViewerPermissions } from "#/components/viewer-permissions";
import type { TouchTakeover } from "#/kernel/candidates";
import type { Touch } from "#/kernel/touch";
import type { ProfileRange } from "#/kernel/visibility";
import { AdminPage } from "#/routes/-components/admin-page";
import {
	type CandidateSearch,
	candidateSearch,
} from "#/routes/-lib/candidate-search";
import type { loadCandidateBoard } from "#/surfaces/rpc/talent-functions";
import { CandidateImports } from "./candidate-imports";
import { CandidateMembers } from "./candidate-members";
import { ResumeDrop } from "./resume-drop";

export type CandidateBoardData = Awaited<ReturnType<typeof loadCandidateBoard>>;

export type CandidateActions = {
	draftTouch: (person: string, text: string, today: string) => Promise<Touch>;
	recordTouch: (
		person: string,
		touch: Touch,
		takeover?: TouchTakeover,
	) => Promise<void>;
	decide: (id: string, choice: Decision | "retry") => Promise<void>;
	upload: (
		range: ProfileRange,
		file: File,
		touch: Touch | null,
	) => Promise<void>;
	loadAssignees: () => Promise<{ id: string; name: string }[]>;
	assignOwners: (
		people: string[],
		toUserId: string | null,
	) => Promise<{ updated: number; skipped: number }>;
	refresh: () => Promise<void> | void;
};

export function CandidateBoard({
	board,
	search,
	actions,
	pending = false,
	today,
	children,
}: {
	board: CandidateBoardData;
	search: CandidateSearch;
	actions: CandidateActions;
	pending?: boolean;
	today: string;
	children?: ReactNode;
}) {
	const { abilities } = useViewerPermissions();
	const operate = abilities["pool:operate"];
	const navigate = useNavigate({ from: "/candidates" });
	const [uploading, setUploading] = useState(false);
	const tab = search.tab ?? "members";
	function showImports() {
		// 已在导入第一页时 URL 不变，导航不会刷新数据，只能手动刷新。
		if (tab === "imports" && !search.page && !search.q && !search.pendingOnly)
			return void actions.refresh();
		void navigate({ search: candidateSearch({ tab: "imports" }) });
	}
	const upload = () => setUploading(true);
	const emptyLibrary =
		board.list.tab === "members" &&
		board.list.table.total === 0 &&
		!board.q &&
		!search.owner &&
		!search.intent &&
		!search.follow;

	return (
		<ResumeDrop
			className="flex min-h-0 flex-1 flex-col overflow-hidden"
			enabled={operate}
			onShowImports={showImports}
			onUploaded={actions.refresh}
			upload={(range, file) => actions.upload(range, file, null)}
		>
			<AdminPage
				fill
				right={
					operate &&
					!emptyLibrary && (
						<Button
							icon={UploadIcon}
							onClick={upload}
							size="small"
							type="primary"
						>
							上传简历
						</Button>
					)
				}
				title="外部人才库"
			>
				{operate && (
					<Tabs
						activeKey={tab}
						items={[
							{ key: "members", label: "全部候选人" },
							{
								key: "imports",
								label: (
									<span className="inline-flex items-center gap-1.5">
										导入与确认
										{board.pendingImports > 0 && (
											<Text as="span" size="xs" type="secondary">
												{board.pendingImports}
											</Text>
										)}
									</span>
								),
							},
						]}
						onChange={(key) =>
							void navigate({
								search: candidateSearch(key === "imports" ? { tab: key } : {}),
							})
						}
						variant="square"
					/>
				)}
				{board.list.tab === "members" ? (
					<CandidateMembers
						actions={actions}
						board={board}
						members={board.list}
						onUpload={operate ? upload : undefined}
						pending={pending}
						search={search}
						today={today}
					/>
				) : (
					<CandidateImports
						actions={actions}
						board={board}
						imports={board.list}
						pending={pending}
						search={search}
					/>
				)}
			</AdminPage>

			{uploading && (
				<ResumeUpload
					afterClose={(uploaded) => {
						setUploading(false);
						if (uploaded) showImports();
					}}
					onUpload={actions.upload}
					refreshImports={actions.refresh}
				/>
			)}
			{children}
		</ResumeDrop>
	);
}
