import { createFileRoute, redirect } from "@tanstack/react-router";
import { auditList } from "#/server/functions";
import {
	AdminPage,
	listSearchParams,
	useListPending,
	useTargetQuery,
} from "../-components/admin-page";
import { AuditTable } from "./-components/audit-table";

/**
 * 审计页：哪个账号在什么时候搜了什么、看了谁、导出了谁、管理了哪个账号，新的在前。只有管理员能进，
 * 服务端同样只对管理员开放（`auditList`）。找词和翻页在服务端做，词和页码写进地址。
 */
export const Route = createFileRoute("/audit")({
	beforeLoad: ({ context }) => {
		if (!context.user?.admin) throw redirect({ to: "/" });
	},
	validateSearch: listSearchParams,
	loaderDeps: ({ search }) => ({ page: search.page, q: search.q }),
	loader: ({ deps }) => auditList({ data: { page: deps.page, q: deps.q } }),
	head: () => ({ meta: [{ title: "审计 · 人才搜索" }] }),
	component: Audit,
});

function Audit() {
	const list = Route.useLoaderData();
	const { q } = Route.useSearch();
	const pending = useListPending("/audit");
	const targetQuery = useTargetQuery("/audit");
	return (
		<AdminPage title="审计">
			<AuditTable
				list={list}
				pending={pending}
				q={q}
				targetQuery={targetQuery ?? q}
			/>
		</AdminPage>
	);
}
