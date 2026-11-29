import { createFileRoute, useRouter } from "@tanstack/react-router";
import { pageParam } from "#/lib/paging";
import {
	addResume,
	changePool,
	loadPoolBoard,
	poolOrganizations,
	reviewResume,
	submitDecision,
} from "#/server/talent-functions";
import { AdminPage, useListPending } from "../-components/admin-page";
import { type PoolActions, PoolBoard } from "./-pool-board";

export const Route = createFileRoute("/pools")({
	validateSearch: (s: Record<string, unknown>) => ({
		page: pageParam(s.page),
		poolId: typeof s.poolId === "string" ? s.poolId : undefined,
		tab: s.tab === "imports" ? ("imports" as const) : undefined,
	}),
	loaderDeps: ({ search }) => ({
		pool: search.poolId,
		tab: search.tab ?? ("members" as const),
		page: search.page ?? 1,
	}),
	loader: ({ deps }) => loadPoolBoard({ data: deps }),
	head: () => ({ meta: [{ title: "外部人才池 · 人才搜索" }] }),
	component: Page,
});

function Page() {
	const board = Route.useLoaderData();
	const pending = useListPending("/pools");
	const router = useRouter();
	const actions: PoolActions = {
		review: (id) => reviewResume({ data: id }),
		decide: async (id, choice) => {
			await submitDecision({ data: { id, choice } });
			await router.invalidate();
		},
		upload: async (poolId, file, touch) => {
			const form = new FormData();
			form.set("pool", poolId);
			form.set("file", file);
			form.set("notes", touch?.notes ?? "");
			if (touch?.intent) form.set("intent", touch.intent);
			if (touch?.nextFollowUp) form.set("nextFollowUp", touch.nextFollowUp);
			if (touch?.touched) form.set("touched", touch.touched);
			await addResume({ data: form });
		},
		savePool: async (data) => {
			await changePool({ data });
			await router.invalidate();
		},
		orgs: () => poolOrganizations(),
		refresh: () => router.invalidate(),
	};
	return (
		<AdminPage title="外部人才池">
			<PoolBoard actions={actions} board={board} pending={pending} />
		</AdminPage>
	);
}
