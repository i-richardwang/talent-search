import { createFileRoute, notFound, useNavigate } from "@tanstack/react-router";
import { DetailDrawer } from "#/components/detail-drawer";
import { Empty } from "#/components/ui/empty";
import { termDetail } from "#/surfaces/rpc/corpus-functions";
import { TermRecord } from "./-components/term-drawer";
import { rejudge } from "./-lib/rejudge";

export const Route = createFileRoute("/terms/$word")({
	loader: async ({ params }) => {
		const detail = await termDetail({ data: { word: params.word } });
		if (!detail) throw notFound();
		return detail;
	},
	component: Term,
	notFoundComponent: TermNotFound,
});

function useClose() {
	const navigate = useNavigate();
	const search = Route.useSearch();
	return () => void navigate({ search, to: "/terms" });
}

function Term() {
	const { user } = Route.useRouteContext();
	return (
		<TermRecord
			close={useClose()}
			rejudge={user?.abilities["term:review"] ? rejudge : undefined}
			term={Route.useLoaderData()}
		/>
	);
}

function TermNotFound() {
	return (
		<DetailDrawer close={useClose()} title={Route.useParams().word}>
			<Empty description="在表上方搜一下相近的写法。" title="没有这个标签" />
		</DetailDrawer>
	);
}
