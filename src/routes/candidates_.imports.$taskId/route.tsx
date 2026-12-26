import {
	createFileRoute,
	redirect,
	useNavigate,
	useRouter,
} from "@tanstack/react-router";
import { RotateCwIcon } from "lucide-react";
import { Button } from "#/components/ui/button";
import { Empty } from "#/components/ui/empty";
import { toast } from "#/components/ui/toast";
import type { Decision } from "#/kernel/resume-import";
import { reviewResume, submitDecision } from "#/surfaces/rpc/talent-functions";
import { candidateSearch } from "../-lib/candidate-search";
import { assertRouteModule } from "../-lib/module-guard";
import { pageTitle } from "../-lib/page-title";
import { ResumeReview } from "./-components/resume-review";
import { ReviewHeader } from "./-components/review-header";

export const Route = createFileRoute("/candidates_/imports/$taskId")({
	staticData: { module: "pool" },
	beforeLoad: ({ context }) => {
		assertRouteModule(context, "pool");
		if (!context.user?.abilities["pool:operate"])
			throw redirect({ search: candidateSearch({}), to: "/candidates" });
	},
	loader: ({ params }) => reviewResume({ data: params.taskId }),
	head: ({ loaderData, match }) => ({
		meta: [
			{
				title: pageTitle(
					match.context.deployment.instanceName,
					"确认简历",
					...(loaderData ? [loaderData.filename] : []),
				),
			},
		],
	}),
	component: ResumeReviewRoute,
	errorComponent: ReviewFailed,
});

const DONE: Record<Decision["action"], string> = {
	new: "已入库",
	link: "已归到原有的人",
	cancel: "已放弃这份简历",
};

function ResumeReviewRoute() {
	const data = Route.useLoaderData();
	const navigate = useNavigate();

	const remaining = data.queue.filter((item) => item.id !== data.id);
	const next = remaining[0];

	return (
		<ResumeReview
			candidates={data.candidates}
			capturedOn={data.capturedOn}
			filename={data.filename}
			initial={data.draft}
			initialTouch={data.touch}
			key={data.id}
			notice={data.message}
			range={data.range}
			onDecision={async (choice) => {
				await submitDecision({ data: { id: data.id, choice } });
				toast.success(
					next
						? `${DONE[choice.action]}，还有 ${remaining.length} 份待确认`
						: `${DONE[choice.action]}，待确认的都处理完了`,
				);
				await (next
					? navigate({
							ignoreBlocker: true,
							params: { taskId: next.id },
							replace: true,
							to: "/candidates/imports/$taskId",
						})
					: navigate({
							ignoreBlocker: true,
							search: candidateSearch({ tab: "imports" }),
							to: "/candidates",
						}));
			}}
			onNavigateQueue={(taskId) =>
				void navigate({ params: { taskId }, to: "/candidates/imports/$taskId" })
			}
			queue={data.queue}
			taskId={data.id}
		/>
	);
}

function ReviewFailed() {
	const router = useRouter();
	return (
		<div className="flex min-h-0 flex-1 flex-col bg-container">
			<ReviewHeader />
			<div className="flex flex-1 items-center justify-center p-6">
				<Empty
					action={
						<Button
							icon={RotateCwIcon}
							onClick={() => router.invalidate()}
							type="fill"
						>
							重试
						</Button>
					}
					description="可能已经入库或被放弃了，也可能暂时打不开。"
					title="找不到这份待确认的简历"
				/>
			</div>
		</div>
	);
}
