import {
	createFileRoute,
	Outlet,
	redirect,
	useLocation,
} from "@tanstack/react-router";
import { auditList } from "#/server/functions";
import { AdminPage, useListPending } from "../-components/admin-page";
import { AuditTable } from "./-components/audit-table";
import { auditSearch } from "./-search";

export const Route = createFileRoute("/audit")({
	beforeLoad: ({ context }) => {
		if (!context.user?.abilities["audit:read"]) throw redirect({ to: "/" });
	},
	validateSearch: auditSearch,
	loaderDeps: ({ search }) => ({
		q: search.q,
		page: search.page,
		view: search.view,
	}),
	loader: ({ deps }) => auditList({ data: deps }),
	head: () => ({ meta: [{ title: "审计 · 人才搜索" }] }),
	component: Audit,
});

function Audit() {
	const list = Route.useLoaderData();
	const { q, view } = Route.useSearch();
	const pending = useListPending("/audit");
	const target = useLocation({
		select: (l) =>
			l.pathname === "/audit" ? auditSearch(l.search) : undefined,
		structuralSharing: true,
	});
	return (
		<AdminPage title="审计">
			<AuditTable
				list={list}
				pending={pending}
				q={q}
				view={view ?? "operations"}
				activeView={(target ? target.view : view) ?? "operations"}
				targetQuery={target?.q ?? q}
			/>
			<Outlet />
		</AdminPage>
	);
}
