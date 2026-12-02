import {
	createFileRoute,
	Link,
	redirect,
	useNavigate,
	useRouter,
} from "@tanstack/react-router";
import { RotateCwIcon } from "lucide-react";
import { Button } from "#/components/ui/button";
import { Empty } from "#/components/ui/empty";
import { toast } from "#/components/ui/toast";
import { reviewResume, submitDecision } from "#/server/talent-functions";
import { PageHeader } from "./-components/page-header";
import { ResumeReview } from "./pools/-resume-review";
import { poolSearch } from "./pools/-search";

export const Route = createFileRoute("/pools_/imports/$taskId")({
	beforeLoad: ({ context }) => {
		if (context.user?.poolAccess !== "operate")
			throw redirect({ search: poolSearch({ all: true }), to: "/pools" });
	},
	loader: ({ params }) => reviewResume({ data: params.taskId }),
	head: ({ loaderData }) => ({
		meta: [
			{
				title: loaderData
					? `确认简历 · ${loaderData.filename} · 人才搜索`
					: "确认简历 · 人才搜索",
			},
		],
	}),
	component: ResumeReviewRoute,
	errorComponent: ReviewFailed,
});

function ResumeReviewRoute() {
	const data = Route.useLoaderData();
	const navigate = useNavigate();

	const remaining = data.queue.filter((item) => item.id !== data.id);
	const nextInQueue = remaining[0];

	return (
		<ResumeReview
			candidates={data.candidates}
			capturedOn={data.capturedOn}
			filename={data.filename}
			initial={data.draft}
			initialTouch={data.touch}
			key={data.id}
			notice={data.message || undefined}
			onDecision={async (choice) => {
				await submitDecision({ data: { id: data.id, choice } });
				if (nextInQueue) {
					toast.success(
						choice.action === "cancel"
							? "已放弃当前导入，正在打开下一份"
							: "已完成入池，正在打开下一份待确认简历",
					);
					await navigate({
						params: { taskId: nextInQueue.id },
						replace: true,
						to: "/pools/imports/$taskId",
					});
				} else {
					toast.success(
						choice.action === "cancel"
							? "已放弃导入"
							: "已完成全部待确认简历入池",
					);
					await navigate({
						search: poolSearch({ all: true, tab: "imports" }),
						to: "/pools",
					});
				}
			}}
			onNavigateQueue={(nextTaskId) =>
				void navigate({
					params: { taskId: nextTaskId },
					to: "/pools/imports/$taskId",
				})
			}
			poolName={data.poolName}
			queue={data.queue}
			taskId={data.id}
		/>
	);
}

function ReviewFailed() {
	const router = useRouter();
	return (
		<div className="flex min-h-0 flex-1 flex-col bg-container">
			<PageHeader title="确认简历" />
			<div className="flex flex-1 items-center justify-center p-6">
				<Empty
					action={
						<div className="flex items-center gap-2">
							<Button
								render={
									<Link
										search={poolSearch({ all: true, tab: "imports" })}
										to="/pools"
									/>
								}
							>
								返回导入记录
							</Button>
							<Button
								icon={RotateCwIcon}
								onClick={() => void router.invalidate()}
								type="fill"
							>
								重试
							</Button>
						</div>
					}
					description="这份简历可能已确认完成、已被放弃，或暂时无法读取。"
					title="找不到这份待确认简历"
				/>
			</div>
		</div>
	);
}
