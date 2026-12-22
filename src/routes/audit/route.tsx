import { createFileRoute, redirect } from "@tanstack/react-router";
import { auditList } from "#/surfaces/rpc/admin-functions";
import { AdminPage, useListTarget } from "../-components/admin-page";
import { MasterDetail } from "../-components/master-detail";
import { titled } from "../-lib/page-title";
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
	head: titled("审计"),
	component: Audit,
});

function Audit() {
	const list = Route.useLoaderData();
	const { q, view } = Route.useSearch();
	const target = useListTarget("/audit");
	return (
		<MasterDetail>
			<AdminPage title="审计">
				<AuditTable
					list={list}
					pending={target !== undefined}
					q={q}
					view={view ?? "operations"}
					activeView={(target ? target.view : view) ?? "operations"}
					targetQuery={target?.q ?? q}
				/>
			</AdminPage>
		</MasterDetail>
	);
}
