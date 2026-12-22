import {
	createFileRoute,
	Link,
	notFound,
	useRouter,
} from "@tanstack/react-router";
import { RotateCwIcon } from "lucide-react";
import { useDeployment } from "#/components/deployment-context";
import { PersonActions } from "#/components/person-actions";
import { type PersonData, PersonProfile } from "#/components/person-detail";
import { PersonTitle } from "#/components/person-summary";
import { Button } from "#/components/ui/button";
import { Empty } from "#/components/ui/empty";
import { localDate } from "#/kernel/format";
import { fetchPerson } from "#/surfaces/rpc/people-functions";
import { PageHeader } from "../-components/page-header";
import { useLocalDay } from "../-lib/local-day";
import { pageTitle } from "../-lib/page-title";
import { useSignedInCheck } from "../-lib/viewer";

export const Route = createFileRoute("/p/$personId")({
	loader: async ({ params }) => {
		const data = await fetchPerson({ data: { personId: params.personId } });
		if (!data) throw notFound();
		return { data, today: localDate(new Date()) };
	},
	head: ({ loaderData, match }) => ({
		meta: [
			{
				title: pageTitle(
					match.context.deployment.instanceName,
					loaderData ? loaderData.data.person.name : "人员档案",
				),
			},
		],
	}),
	component: ProfileRoute,
	notFoundComponent: MissingProfile,
	errorComponent: FailedProfile,
});

function ProfileRoute() {
	const { data, today } = Route.useLoaderData();
	useLocalDay(today, Route.id);
	return (
		<PersonProfilePage data={data} key={data.person.personId} today={today} />
	);
}

export function PersonProfilePage({
	data,
	today,
}: {
	data: PersonData;
	today: string;
}) {
	return (
		<>
			<PageHeader
				right={<PersonActions owner={data.owner} person={data.person} />}
				title={<PersonTitle person={data.person} />}
			/>
			<main className="flex min-h-0 flex-1 flex-col" id="main" tabIndex={-1}>
				<PersonProfile data={data} today={today} />
			</main>
		</>
	);
}

function MissingProfile() {
	const { modules } = useDeployment();
	return (
		<>
			<PageHeader title="人员档案" />
			<main
				className="flex flex-1 items-center justify-center"
				id="main"
				tabIndex={-1}
			>
				<Empty
					action={
						<Button render={<Link to="/" />} type="primary">
							回到首页
						</Button>
					}
					description={
						modules.pool
							? "这个人不在人才库里，或者不在你能看到的范围里。"
							: "找不到这位员工，或者不在你能看到的范围里。"
					}
					size="large"
					title="找不到这个人"
				/>
			</main>
		</>
	);
}

function FailedProfile({ reset }: { reset: () => void }) {
	const router = useRouter();
	useSignedInCheck();
	return (
		<>
			<PageHeader title="人员档案" />
			<main
				className="flex flex-1 items-center justify-center"
				id="main"
				tabIndex={-1}
			>
				<Empty
					action={
						<Button
							icon={RotateCwIcon}
							onClick={() => {
								reset();
								void router.invalidate();
							}}
						>
							重新加载
						</Button>
					}
					description="可能是网络或服务器的临时问题，重新加载一次试试。"
					size="large"
					title="没能打开这份档案"
				/>
			</main>
		</>
	);
}
