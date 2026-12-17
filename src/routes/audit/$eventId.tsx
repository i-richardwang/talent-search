import { createFileRoute, notFound, useNavigate } from "@tanstack/react-router";
import { DetailDrawer } from "#/components/detail-drawer";
import { Empty } from "#/components/ui/empty";
import { pageParam } from "#/kernel/paging";
import { auditEventPeople } from "#/surfaces/rpc/admin-functions";
import { recordIdParam } from "../-lib/record-id";
import { AuditPeopleDrawer } from "./-components/people-drawer";

export const Route = createFileRoute("/audit/$eventId")({
	validateSearch: (s: Record<string, unknown>): { members?: number } => ({
		members: pageParam(s.members),
	}),
	loaderDeps: ({ search }) => ({ page: search.members }),
	loader: async ({ params, deps }) => {
		const id = recordIdParam(params.eventId);
		const event = await auditEventPeople({ data: { id, page: deps.page } });
		if (!event) throw notFound();
		return event;
	},
	component: People,
	notFoundComponent: Missing,
});

function useClose() {
	const navigate = useNavigate();
	const { members: _members, ...search } = Route.useSearch();
	return () => void navigate({ to: "/audit", search });
}
function Missing() {
	return (
		<DetailDrawer title="人员明细" close={useClose()}>
			<Empty
				title="找不到这条人员记录"
				description="返回审计列表选择一条有人员的记录。"
			/>
		</DetailDrawer>
	);
}
function People() {
	return (
		<AuditPeopleDrawer
			event={Route.useLoaderData()}
			eventId={Route.useParams().eventId}
			search={Route.useSearch()}
			close={useClose()}
		/>
	);
}
