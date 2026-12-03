import { useNavigate, useRouter } from "@tanstack/react-router";
import { SearchXIcon, UsersIcon } from "lucide-react";
import { type ReactNode, useState } from "react";
import { usePoolPermissions } from "#/components/pool-permissions";
import {
	Roster,
	type RosterPerson,
	TouchDialog,
} from "#/components/roster-cells";
import { Button } from "#/components/ui/button";
import { Empty } from "#/components/ui/empty";
import { Text } from "#/components/ui/text";
import { toast } from "#/components/ui/toast";
import { downloadRoster, EXPORT_LIMIT_HINT, EXPORT_MAX } from "#/lib/export";
import { exportMembers } from "#/server/list-functions";
import { draftTouch, recordTouch } from "#/server/talent-functions";
import { AdminBody, ListSurface } from "../../../-components/admin-page";
import type { ListBoard } from "../-lib/list-board";
import type { ListSearch } from "../-lib/list-search";
import { ListBrief } from "./list-brief";
import { ListFilters } from "./list-filters";
import { ListHeader } from "./list-header";
import { ListKanban } from "./list-kanban";
import { ListTable } from "./list-table";

/**
 * 一份寻访清单：页头是面包屑和清单的动作，正文是岗位说明、筛选和名单。名单可以看表格，
 * 也可以按阶段看看板。
 */
export function ListWorkspace({
	external: poolAccess,
	search,
	today,
	children,
	...board
}: ListBoard & {
	/** 当前账号能看外部人才。 */
	external: boolean;
	search: ListSearch;
	today: string;
	children?: ReactNode;
}) {
	const navigate = useNavigate({ from: "/lists/$listId" });
	const router = useRouter();
	const { operate } = usePoolPermissions();
	const { list, table, externalMembers } = board;
	const [contact, setContact] = useState<RosterPerson | null>(null);
	const external = poolAccess && externalMembers > 0;
	const mixed = external && list.members > externalMembers;
	const showExternal =
		(external || Boolean(search.owner || search.intent || search.follow)) &&
		search.type !== "在职员工";
	const filtered = Boolean(
		search.q ||
			search.type ||
			search.owner ||
			search.stage ||
			search.intent ||
			search.follow,
	);
	const boardView = search.view === "board";

	function update(patch: Partial<ListSearch>) {
		void navigate({ search: { ...search, ...patch, page: undefined } });
	}

	async function exportRoster() {
		if (table.total > EXPORT_MAX) return void toast.error(EXPORT_LIMIT_HINT);
		try {
			const rows = await exportMembers({
				data: {
					follow: showExternal ? search.follow : undefined,
					intent: showExternal ? search.intent : undefined,
					list: list.id,
					owner: showExternal ? search.owner : undefined,
					q: search.q ?? "",
					sort: poolAccess ? search.sort : undefined,
					stage: search.stage,
					today,
					type: poolAccess ? search.type : undefined,
				},
			});
			await downloadRoster(
				rows.map((r, i) => ({ ...r, evidence: [], rank: i + 1 })),
				[],
				false,
				list.name,
			);
			toast.success(`已导出 ${rows.length} 人`);
		} catch (error) {
			toast.error(
				error instanceof Error && error.message === EXPORT_LIMIT_HINT
					? EXPORT_LIMIT_HINT
					: "没有导出，请刷新后再试",
			);
		}
	}

	const empty = filtered ? (
		<Empty
			action={<Button onClick={() => update({ ...CLEARED })}>清除筛选</Button>}
			icon={SearchXIcon}
			size="large"
			title="没有符合筛选的人"
		/>
	) : (
		<Empty
			description="在搜索结果、人才池或人的档案里勾选「加入清单」，人就会出现在这里。"
			icon={UsersIcon}
			size="large"
			title="清单里还没有人"
		/>
	);

	// 清单里没人、也没有筛选时没什么可筛的，不画筛选条
	const filters = (table.total > 0 || filtered) && (
		<ListFilters
			external={showExternal}
			listId={list.id}
			mixed={mixed}
			onChange={update}
			owners={board.owners}
			search={search}
		/>
	);

	return (
		<Roster
			refresh={() => router.invalidate()}
			saveTouch={async (person, touch, takeover) => {
				await recordTouch({ data: { person, takeover, touch } });
			}}
			today={today}
		>
			{boardView ? (
				<>
					<ListHeader
						list={list}
						onExport={table.total ? exportRoster : undefined}
					/>
					<main
						className="flex min-h-0 flex-1 flex-col overflow-hidden"
						id="main"
						tabIndex={-1}
					>
						<div className="flex shrink-0 flex-col gap-4 px-6 pt-6 pb-4">
							<ListBrief list={list} />
							{filters}
							{board.boardTruncated && (
								<Text size="sm" type="secondary">
									看板只排得下前 {board.boardLimit} 人，换成表格可以看全部{" "}
									{table.total} 人。
								</Text>
							)}
						</div>
						{table.total > 0 ? (
							<ListKanban
								board={board}
								onContact={operate ? setContact : undefined}
								search={search}
								today={today}
							/>
						) : (
							<div className="flex flex-1 items-center justify-center px-6 pb-16">
								{empty}
							</div>
						)}
					</main>
				</>
			) : (
				<>
					<ListHeader
						list={list}
						onExport={table.total ? exportRoster : undefined}
					/>
					<AdminBody fill>
						<ListBrief list={list} />
						{filters}
						<ListSurface>
							{table.total > 0 ? (
								<ListTable
									board={board}
									external={showExternal}
									onContact={operate ? setContact : undefined}
									search={search}
								/>
							) : (
								empty
							)}
						</ListSurface>
					</AdminBody>
				</>
			)}
			{contact && (
				<TouchDialog
					draft={(person, text, day) =>
						draftTouch({ data: { person, text, today: day } })
					}
					onClose={() => setContact(null)}
					person={contact}
				/>
			)}
			{children}
		</Roster>
	);
}

const CLEARED: Partial<ListSearch> = {
	follow: undefined,
	intent: undefined,
	owner: undefined,
	q: undefined,
	stage: undefined,
	type: undefined,
};
