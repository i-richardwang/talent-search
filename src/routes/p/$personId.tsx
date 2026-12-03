import {
	createFileRoute,
	Link,
	notFound,
	useRouter,
} from "@tanstack/react-router";
import { RotateCwIcon } from "lucide-react";
import { PersonActions } from "#/components/person-actions";
import { type PersonData, PersonProfile } from "#/components/person-detail";
import { PersonTitle } from "#/components/person-summary";
import { Button } from "#/components/ui/button";
import { Empty } from "#/components/ui/empty";
import { localDate } from "#/lib/format";
import { fetchPerson } from "#/server/functions";
import { PageHeader } from "../-components/page-header";
import { useLocalDay } from "../-lib/local-day";

export const Route = createFileRoute("/p/$personId")({
	loader: async ({ params }) => {
		const data = await fetchPerson({ data: { personId: params.personId } });
		if (!data) throw notFound();
		return { data, today: localDate(new Date()) };
	},
	head: ({ loaderData }) => ({
		meta: [
			{
				title: loaderData
					? `${loaderData.data.person.name} · 人才搜索`
					: "人员档案 · 人才搜索",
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

/**
 * 完整档案这一屏：页头是名字和编号，右边登记联系、加入清单；正文是宽版的同一份详情。
 * 从哪来的回哪去交给浏览器的后退，页头不另放一级「返回」。
 */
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
					description="这个人不在人才库里，或者不在你能看到的范围里。"
					size="large"
					title="找不到这个人"
				/>
			</main>
		</>
	);
}

function FailedProfile({ reset }: { reset: () => void }) {
	const router = useRouter();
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
