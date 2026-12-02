import {
	createFileRoute,
	Link,
	notFound,
	useRouter,
} from "@tanstack/react-router";
import { Columns2Icon, PlusIcon, RotateCwIcon } from "lucide-react";
import { useRef, useState } from "react";
import { PersonActions } from "#/components/person-actions";
import { PersonCareer } from "#/components/person-career";
import { PersonInterviews } from "#/components/person-interviews";
import { PersonLists } from "#/components/person-lists";
import { PersonSummary } from "#/components/person-summary";
import { PersonTouches, type TouchEditor } from "#/components/person-touches";
import { usePoolPermissions } from "#/components/pool-permissions";
import { ResumeSources } from "#/components/resume-sources";
import { ActionIcon } from "#/components/ui/action-icon";
import { Block } from "#/components/ui/block";
import { Breadcrumb } from "#/components/ui/breadcrumb";
import { Button } from "#/components/ui/button";
import { Empty } from "#/components/ui/empty";
import { ScrollArea } from "#/components/ui/scroll-area";
import { Tabs } from "#/components/ui/tabs";
import { cn } from "#/lib/utils";
import type { EducationEntry, InterviewEntry } from "#/search/result";
import { dataPerson } from "#/server/functions";
import { PageHeader } from "../-components/page-header";

export const Route = createFileRoute("/p/$personId")({
	loader: async ({ params }) => {
		const profile = await dataPerson({ data: { personId: params.personId } });
		if (!profile) throw notFound();
		return profile;
	},
	component: PersonProfileRoute,
	notFoundComponent: MissingProfile,
	errorComponent: FailedProfile,
});

function PersonProfileRoute() {
	const profile = Route.useLoaderData();
	return <PersonProfile key={profile.person.personId} {...profile} />;
}

type PersonProfileProps = Omit<
	NonNullable<Awaited<ReturnType<typeof dataPerson>>>,
	"educations" | "interviews"
> & {
	educations?: readonly EducationEntry[];
	interviews?: readonly InterviewEntry[];
};

export function PersonProfile({
	person,
	educations = [],
	interviews = [],
	segments,
	sources,
	touches,
	lists,
}: PersonProfileProps) {
	const router = useRouter();
	const { operate } = usePoolPermissions();
	const [tab, setTab] = useState<"career" | "interviews" | "sources">("career");
	const [split, setSplit] = useState(false);
	const [editor, setEditor] = useState<TouchEditor>(null);
	const touchHeading = useRef<HTMLHeadingElement>(null);
	const external = person.talentType === "外部候选人";
	const canRecord = external && operate;
	const showSources = external || sources.length > 0;
	const showInterviews = interviews.length > 0;
	const showTabs = showSources || showInterviews;
	const fileCount = sources.filter((s) => s.has_file).length;
	const hasResumeFiles = fileCount > 0;
	const sourcesTabLabel = fileCount
		? `简历原件 · ${fileCount}`
		: sources.length
			? `档案来源 · ${sources.length}`
			: "简历原件";
	const showTouches = external || touches.length > 0;
	const isSplit = hasResumeFiles && split;

	function record() {
		setEditor((current) => current ?? "new");
		touchHeading.current?.focus({ preventScroll: true });
		touchHeading.current?.scrollIntoView({ block: "nearest" });
	}

	return (
		<>
			<PageHeader
				leadingAction={
					<Breadcrumb
						className="ms-1.5"
						items={[
							{
								key: "back",
								label: "返回",
								onClick: () => {
									if (window.history.length > 1) window.history.back();
									else void router.navigate({ to: "/" });
								},
							},
							{
								key: "person",
								label: person.name,
							},
						]}
					/>
				}
				title={null}
				right={
					<PersonActions
						person={person}
						sources={sources}
						onRecordTouch={record}
					/>
				}
			/>
			<ScrollArea className="min-h-0 flex-1">
				<main
					className={cn(
						"mx-auto grid w-full grid-cols-1 gap-6 px-6 pt-6 pb-24 lg:items-start",
						isSplit
							? "max-w-[92rem] lg:grid-cols-[minmax(0,1fr)_21rem]"
							: "max-w-admin lg:grid-cols-[minmax(0,1fr)_22rem] xl:grid-cols-[minmax(0,1fr)_24rem]",
					)}
					id="main"
					tabIndex={-1}
				>
					<div className="flex min-w-0 flex-col gap-5">
						<div className="border-border-secondary border-b pb-5">
							<PersonSummary
								person={person}
								resumePreview={
									hasResumeFiles && !isSplit && tab === "career"
										? () => {
												if (window.matchMedia("(min-width: 80rem)").matches) {
													setSplit(true);
												} else {
													setTab("sources");
												}
											}
										: "hidden"
								}
								sources={sources}
								variant="hero"
							/>
						</div>

						<div className="flex min-w-0 flex-col gap-4">
							{showTabs && (
								<Tabs
									activeKey={isSplit ? "career" : tab}
									extra={
										hasResumeFiles ? (
											<Button
												className="hidden xl:inline-flex"
												icon={Columns2Icon}
												onClick={() => {
													const next = !split;
													setSplit(next);
													if (next) setTab("career");
												}}
												size="small"
												type={isSplit ? "fill" : "text"}
											>
												{isSplit ? "退出对照" : "履历与原件对照"}
											</Button>
										) : undefined
									}
									items={[
										{ key: "career", label: "履历" },
										...(showInterviews
											? [
													{
														key: "interviews",
														label: `面试记录 · ${interviews.length}`,
													},
												]
											: []),
										...(showSources
											? [
													{
														key: "sources",
														label: sourcesTabLabel,
													},
												]
											: []),
									]}
									onChange={(next) => {
										setSplit(false);
										setTab(
											next === "sources" || next === "interviews"
												? next
												: "career",
										);
									}}
								/>
							)}
							{isSplit ? (
								<div className="grid grid-cols-1 gap-6 xl:grid-cols-2 xl:items-start">
									<PersonCareer
										educations={educations}
										hireDate={person.hireDate}
										segments={segments}
									/>
									<div className="xl:sticky xl:top-6">
										<ResumeSources
											embedPreview
											items={sources}
											personId={person.personId}
										/>
									</div>
								</div>
							) : showInterviews && tab === "interviews" ? (
								<PersonInterviews items={interviews} />
							) : showSources && tab === "sources" ? (
								<ResumeSources
									embedPreview
									items={sources}
									personId={person.personId}
								/>
							) : (
								<PersonCareer
									educations={educations}
									hireDate={person.hireDate}
									segments={segments}
								/>
							)}
						</div>
					</div>
					<aside
						className="flex min-w-0 flex-col gap-4 lg:sticky lg:top-6"
						aria-label="寻访与联系"
					>
						<Block
							as="section"
							aria-labelledby="profile-lists"
							gap={12}
							padding={16}
							variant="outlined"
						>
							<h2 id="profile-lists" className="font-medium text-base text-fg">
								寻访清单
							</h2>
							<PersonLists data={lists} person={person.personId} />
						</Block>
						{showTouches && (
							<Block
								as="section"
								aria-labelledby="profile-touches"
								gap={12}
								padding={16}
								variant="outlined"
							>
								<div className="flex flex-wrap items-center justify-between gap-2">
									<h2
										id="profile-touches"
										className="font-medium text-base text-fg"
										ref={touchHeading}
										tabIndex={-1}
									>
										联系记录{" "}
										<span className="font-normal text-fg-secondary text-xs tabular-nums">
											· {touches.length}
										</span>
									</h2>
									{canRecord && (
										<ActionIcon
											disabled={editor !== null}
											icon={PlusIcon}
											onClick={record}
											size="small"
											title="登记联系"
										/>
									)}
								</div>
								<PersonTouches
									flat
									person={person}
									items={touches}
									editor={canRecord ? editor : null}
									edit={setEditor}
									onAdd={canRecord ? record : undefined}
								/>
							</Block>
						)}
					</aside>
				</main>
			</ScrollArea>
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
							回到搜索
						</Button>
					}
					description="这条人员档案不存在，或当前账号无权查看。"
					size="large"
					title="没有找到这位成员"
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
							重试
						</Button>
					}
					description="请稍后重试，或返回上一页。"
					size="large"
					title="档案加载失败"
				/>
			</main>
		</>
	);
}
