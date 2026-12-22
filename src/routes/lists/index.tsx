import { createFileRoute, Link, useRouter } from "@tanstack/react-router";
import { ListIcon, SearchXIcon } from "lucide-react";
import { useMemo, useState } from "react";
import { ListEditor } from "#/components/sourcing-list-actions";
import { SourcingListCard } from "#/components/sourcing-list-card";
import { Button } from "#/components/ui/button";
import { Empty } from "#/components/ui/empty";
import { FilterSelect } from "#/components/ui/filter-button";
import { SearchBar } from "#/components/ui/search-bar";
import { Tabs } from "#/components/ui/tabs";
import { LIST_STATUS_LABEL, LIST_STATUSES } from "#/kernel/sourcing-list";
import { loadLists } from "#/surfaces/rpc/list-functions";
import { AdminPage } from "../-components/admin-page";
import { moduleGuard } from "../-lib/module-guard";
import { titled } from "../-lib/page-title";

export const Route = createFileRoute("/lists/")({
	staticData: { module: "sourcing" },
	beforeLoad: moduleGuard("sourcing"),
	validateSearch: (s: Record<string, unknown>): { status?: "archived" } =>
		s.status === "archived" ? { status: "archived" } : {},
	head: titled("寻访清单"),
	loader: async () => ({ rows: await loadLists() }),
	component: Lists,
});

const SCOPE_OPTIONS = [
	{ value: "all", label: "不限" },
	{ value: "mine", label: "我创建的" },
	{ value: "shared", label: "组织共享" },
] as const;

function Lists() {
	const { rows } = Route.useLoaderData();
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
			`${r.name} ${r.brief}`.toLowerCase().includes(needle),
		);
	}, [scoped, query]);
	return (
		<AdminPage
			right={
				<ListEditor
					buttonSize="small"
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
								<FilterSelect
									label="来源"
									onChange={setScope}
									options={SCOPE_OPTIONS}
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
					label: LIST_STATUS_LABEL[value],
				}))}
				onChange={(v) => {
					setQuery("");
					setScope("all");
					void navigate({ search: v === "archived" ? { status: v } : {} });
				}}
				variant="square"
			/>
			{visible.length ? (
				<div className="grid grid-cols-1 gap-3 @xl:grid-cols-2">
					{visible.map((l) => (
						<SourcingListCard key={l.id} list={l} />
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
					action={
						status === "active" && (
							<Button render={<Link to="/" />}>去搜人</Button>
						)
					}
					description={
						status === "active"
							? "一个招聘需求建一份清单。新建一份，或者在搜索结果里勾选几个人「加入清单」。"
							: "归档的清单会留在这里，打开后可以恢复。"
					}
					icon={ListIcon}
					size="large"
					title={status === "active" ? "还没有进行中的清单" : "没有归档的清单"}
				/>
			)}
		</AdminPage>
	);
}
