import { createFileRoute, Link, useRouter } from "@tanstack/react-router";
import { ListIcon } from "lucide-react";
import { ListEditor } from "#/components/sourcing-list-actions";
import { Empty } from "#/components/ui/empty";
import { GroupBlock, GroupBlockItem } from "#/components/ui/group-block";
import { Segmented } from "#/components/ui/segmented";
import { dots } from "#/lib/format";
import { LIST_STATUS_LABEL, LIST_STATUSES } from "#/lib/sourcing-list";
import { loadLists } from "#/server/list-functions";
import { AdminPage } from "../-components/admin-page";

export const Route = createFileRoute("/lists/")({
	validateSearch: (s: Record<string, unknown>): { status?: "archived" } =>
		s.status === "archived" ? { status: "archived" } : {},
	head: () => ({ meta: [{ title: "寻访清单 · 人才搜索" }] }),
	loader: () => loadLists(),
	component: Lists,
});
function Lists() {
	const rows = Route.useLoaderData();
	const { status = "active" } = Route.useSearch();
	const router = useRouter();
	const navigate = Route.useNavigate();
	const visible = rows.filter((r) => r.status === status);
	return (
		<AdminPage title="寻访清单">
			<div className="flex items-center justify-between gap-3">
				<Segmented
					aria-label="清单状态"
					value={status}
					options={LIST_STATUSES.map((value) => ({
						value,
						label: LIST_STATUS_LABEL[value],
					}))}
					onChange={(v) =>
						void navigate({ search: v === "archived" ? { status: v } : {} })
					}
				/>
				<ListEditor
					done={async (listId) => {
						await router.invalidate();
						await router.navigate({ to: "/lists/$listId", params: { listId } });
					}}
				/>
			</div>
			{visible.length ? (
				<GroupBlock title={status === "active" ? "进行中的清单" : "已归档清单"}>
					{visible.map((l) => (
						<GroupBlockItem
							icon={ListIcon}
							key={l.id}
							title={l.name}
							description={dots(l.brief, l.root && l.title)}
							extra={`${l.members} 人`}
							render={<Link to="/lists/$listId" params={{ listId: l.id }} />}
						/>
					))}
				</GroupBlock>
			) : (
				<Empty
					title={status === "active" ? "还没有进行中的清单" : "没有已归档清单"}
					description={
						status === "active"
							? "新建清单，开始收集本次寻访的人选。"
							: "已归档的清单会显示在这里。"
					}
				/>
			)}
		</AdminPage>
	);
}
