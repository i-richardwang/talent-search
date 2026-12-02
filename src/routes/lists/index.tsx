import { createFileRoute, Link, useRouter } from "@tanstack/react-router";
import { ListIcon } from "lucide-react";
import { ListProgressMeta } from "#/components/candidate-status";
import { ListEditor } from "#/components/sourcing-list-actions";
import { Empty } from "#/components/ui/empty";
import { GroupBlock, GroupBlockItem } from "#/components/ui/group-block";
import { Tabs } from "#/components/ui/tabs";
import { localDate } from "#/lib/format";
import { LIST_STATUS_LABEL, LIST_STATUSES } from "#/lib/sourcing-list";
import { loadLists } from "#/server/list-functions";
import { AdminPage } from "../-components/admin-page";
import { useLocalDay } from "../-lib/local-day";

export const Route = createFileRoute("/lists/")({
	validateSearch: (s: Record<string, unknown>): { status?: "archived" } =>
		s.status === "archived" ? { status: "archived" } : {},
	head: () => ({ meta: [{ title: "寻访清单 · 人才搜索" }] }),
	loader: async () => {
		const today = localDate(new Date());
		return { today, rows: await loadLists({ data: today }) };
	},
	component: Lists,
});
function Lists() {
	const { rows, today } = Route.useLoaderData();
	useLocalDay(today, Route.id);
	const { status = "active" } = Route.useSearch();
	const router = useRouter();
	const navigate = Route.useNavigate();
	const visible = rows.filter((r) => r.status === status);
	const counts = {
		active: rows.filter((r) => r.status === "active").length,
		archived: rows.filter((r) => r.status === "archived").length,
	};
	return (
		<AdminPage
			right={
				<ListEditor
					buttonType="primary"
					done={async (listId) => {
						await router.invalidate();
						await router.navigate({ to: "/lists/$listId", params: { listId } });
					}}
				/>
			}
			title="寻访清单"
		>
			<Tabs
				activeKey={status}
				items={LIST_STATUSES.map((value) => ({
					key: value,
					label: `${LIST_STATUS_LABEL[value]} · ${counts[value]}`,
				}))}
				onChange={(v) =>
					void navigate({ search: v === "archived" ? { status: v } : {} })
				}
				variant="square"
			/>
			{visible.length ? (
				<GroupBlock>
					{visible.map((l) => (
						<GroupBlockItem
							icon={ListIcon}
							key={l.id}
							title={l.name}
							description={l.brief || (l.root ? l.title : undefined)}
							extra={
								<ListProgressMeta
									active={status === "active"}
									dueFollow={l.dueFollow}
									inProgress={l.inProgress}
									members={l.members}
								/>
							}
							render={<Link to="/lists/$listId" params={{ listId: l.id }} />}
						/>
					))}
				</GroupBlock>
			) : (
				<Empty
					icon={ListIcon}
					size="large"
					title={status === "active" ? "还没有进行中的清单" : "没有已归档清单"}
					description={
						status === "active"
							? "寻访清单用于围绕单个招聘需求整理候选人短名单，可同时收录在职员工与外部候选人。"
							: "已归档的清单会保留在这里，随时可以恢复。"
					}
				/>
			)}
		</AdminPage>
	);
}
