import { createFileRoute, useRouter } from "@tanstack/react-router";
import { ListIcon, SearchXIcon } from "lucide-react";
import { useMemo, useState } from "react";
import { ListEditor } from "#/components/sourcing-list-actions";
import { SourcingListCard } from "#/components/sourcing-list-card";
import { Button } from "#/components/ui/button";
import { Empty } from "#/components/ui/empty";
import { FilterPills } from "#/components/ui/filter-pills";
import { SearchBar } from "#/components/ui/search-bar";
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
	const [query, setQuery] = useState("");
	const [scope, setScope] = useState<"all" | "mine" | "shared">("all");
	const byStatus = useMemo(
		() => rows.filter((r) => r.status === status),
		[rows, status],
	);
	const hasShared = useMemo(
		() => byStatus.some((r) => r.visibility === "org"),
		[byStatus],
	);
	const effectiveScope = hasShared ? scope : "all";
	const scoped = useMemo(() => {
		if (effectiveScope === "mine") return byStatus.filter((r) => r.isOwner);
		if (effectiveScope === "shared")
			return byStatus.filter((r) => r.visibility === "org");
		return byStatus;
	}, [byStatus, effectiveScope]);
	const visible = useMemo(() => {
		const needle = query.trim().toLowerCase();
		if (!needle) return scoped;
		return scoped.filter((r) =>
			`${r.name} ${r.brief ?? ""} ${r.title ?? ""} ${r.ownerName ?? ""} ${r.orgPath ?? ""}`
				.toLowerCase()
				.includes(needle),
		);
	}, [scoped, query]);
	const counts = {
		active: rows.filter((r) => r.status === "active").length,
		archived: rows.filter((r) => r.status === "archived").length,
	};
	const scopeOptions = useMemo(
		() => [
			{ value: "all" as const, label: "全部", count: byStatus.length },
			{
				value: "mine" as const,
				label: "我创建的",
				count: byStatus.filter((r) => r.isOwner).length,
			},
			{
				value: "shared" as const,
				label: "团队共享",
				count: byStatus.filter((r) => r.visibility === "org").length,
			},
		],
		[byStatus],
	);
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
				extra={
					byStatus.length > 0 && (
						<div className="flex flex-wrap items-center gap-2">
							{hasShared && (
								<FilterPills
									aria-label="清单来源"
									onChange={setScope}
									options={scopeOptions}
									value={effectiveScope}
								/>
							)}
							<SearchBar
								aria-label="筛选寻访清单"
								expandable
								onChange={setQuery}
								onSearch={setQuery}
								placeholder="搜索清单名称或说明"
								value={query}
							/>
						</div>
					)
				}
				items={LIST_STATUSES.map((value) => ({
					key: value,
					label: `${LIST_STATUS_LABEL[value]} · ${counts[value]}`,
				}))}
				onChange={(v) => {
					setQuery("");
					setScope("all");
					void navigate({ search: v === "archived" ? { status: v } : {} });
				}}
				variant="square"
			/>
			{visible.length ? (
				<div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
					{visible.map((l) => (
						<SourcingListCard
							key={l.id}
							list={{
								id: l.id,
								name: l.name,
								description:
									l.brief ||
									(l.root
										? l.title
										: l.criteriaLabels.join(" · ") || undefined),
								members: l.members,
								pending: l.pending,
								inProgress: l.inProgress,
								advanced: l.advanced,
								dueFollow: l.dueFollow,
								visibility: l.visibility,
								orgPath: l.orgPath,
								ownerName: l.ownerName,

								active: status === "active",
							}}
						/>
					))}
				</div>
			) : query.trim() ? (
				<Empty
					action={<Button onClick={() => setQuery("")}>清除搜索</Button>}
					icon={SearchXIcon}
					size="large"
					title={`没有找到包含「${query.trim()}」的清单`}
				/>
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
