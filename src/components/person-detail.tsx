import { Columns2Icon } from "lucide-react";
import { type ReactNode, useState } from "react";
import type { PersonDetail as PersonDetailData } from "#/search/result";
import type { TouchEntry } from "#/server/person-touches";
import type { ResumeSource } from "#/server/resume-files";
import type { PersonListData } from "#/server/sourcing-lists";
import { DetailSection } from "./detail-drawer";
import { PersonCareer } from "./person-career";
import { PersonInterviews } from "./person-interviews";
import { ListScene, PersonLists } from "./person-lists";
import { PersonSummary } from "./person-summary";
import { PersonTouches } from "./person-touches";
import { usePoolPermissions } from "./pool-permissions";
import { ResumePreview, ResumeSources, resumeFiles } from "./resume-sources";
import { Button } from "./ui/button";
import { ScrollArea } from "./ui/scroll-area";
import { Tabs } from "./ui/tabs";

/*
 * 一个人的详情。抽屉（人才池、清单、我的跟进、人员总库）、搜索右栏和完整档案只是外壳：
 * 外壳定宽度、怎么关、能不能切换上一位下一位，页头左边放 `PersonTitle`、右边放
 * `PersonActions`；内容都在这里，不因入口而变。从清单打开时概要下面多一块这份清单里的
 * 阶段和备注，从搜索打开时履历里标出算数的段。
 */

/** 详情读到的全部：`fetchPerson` 的返回。 */
export type PersonData = PersonDetailData & {
	sources: ResumeSource[];
	touches: TouchEntry[];
	lists: PersonListData;
};

/** 从哪打开的：清单和搜索各多一样东西，其余入口不传。 */
export type PersonScene =
	| {
			kind: "list";
			listId: string;
			/** 能改这份清单的成员（`canEditMembers`）。 */
			canEdit: boolean;
	  }
	| {
			kind: "search";
			/** 算数的经历段（`claim-lines.ts` 的 `countedOf`）。 */
			counted: ReadonlySet<number>;
			/** 这条搜索的每一轮：推荐的清单来自这条搜索时，不给「去搜索里确认」。 */
			turnIds: readonly string[];
	  };

type TabKey = "career" | "touches" | "interviews" | "sources" | "lists";

/** 页签：履历总在；联系记录和简历原件外部候选人才有（员工有记录时也有）；面试记录有记录才有。 */
function tabsOf(data: PersonData) {
	const external = data.person.talentType === "外部候选人";
	return {
		touches: external || data.touches.length > 0,
		interviews: data.interviews.length > 0,
		sources: external || data.sources.length > 0,
	};
}

/**
 * 单栏的详情：概要、场景那一块、一排页签。抽屉和搜索右栏用；滚动归外壳。
 * 外壳按人换 `key`，换人时回到「履历」。
 */
export function PersonDetail({
	data,
	today,
	scene,
}: {
	data: PersonData;
	today: string;
	scene?: PersonScene;
}) {
	const [tab, setTab] = useState<TabKey>("career");
	const shown = tabsOf(data);
	const items: { key: TabKey; label: string }[] = [
		{ key: "career", label: "履历" },
		...(shown.touches ? [{ key: "touches" as const, label: "联系记录" }] : []),
		...(shown.interviews
			? [{ key: "interviews" as const, label: "面试记录" }]
			: []),
		...(shown.sources ? [{ key: "sources" as const, label: "简历原件" }] : []),
		{ key: "lists", label: "寻访清单" },
	];
	const active = items.some((item) => item.key === tab) ? tab : "career";
	return (
		<div className="flex min-w-0 flex-col gap-4">
			<Overview data={data} scene={scene} today={today} />
			<Tabs
				activeKey={active}
				items={items}
				onChange={(key) => setTab(key as TabKey)}
				variant="square"
			/>
			<Section data={data} scene={scene} tab={active} today={today} />
		</div>
	);
}

/**
 * 完整档案：同样的几块用宽度排成两栏，左边概要和履历、面试记录、简历原件，右边联系记录和
 * 寻访清单。有原件时履历可以和原件左右对照：左边一栏是全部内容，右边一栏是原件。
 * 滚动在这里，外壳只给页头。
 */
export function PersonProfile({
	data,
	today,
}: {
	data: PersonData;
	today: string;
}) {
	const [tab, setTab] = useState<"career" | "interviews" | "sources">("career");
	const [split, setSplit] = useState(false);
	const shown = tabsOf(data);
	const files = resumeFiles(data.sources);
	const active =
		(tab === "interviews" && shown.interviews) ||
		(tab === "sources" && shown.sources)
			? tab
			: "career";
	const comparing = split && active === "career" && files.length > 0;
	const items = [
		{ key: "career", label: "履历" },
		...(shown.interviews ? [{ key: "interviews", label: "面试记录" }] : []),
		...(shown.sources ? [{ key: "sources", label: "简历原件" }] : []),
	];

	const main = (
		<div className="flex min-w-0 flex-col gap-4">
			<Overview data={data} today={today} />
			{/* 只有履历时一排页签只有一项，不画：履历自己有小标题 */}
			{items.length > 1 && (
				<Tabs
					activeKey={active}
					extra={
						active === "career" &&
						files.length > 0 && (
							/* 对照要两栏都放得下：宽屏才给 */
							<Button
								className="max-xl:hidden"
								icon={Columns2Icon}
								onClick={() => setSplit(!comparing)}
								size="small"
								type={comparing ? "fill" : "text"}
							>
								{comparing ? "退出对照" : "履历与原件对照"}
							</Button>
						)
					}
					items={items}
					onChange={(key) => {
						setSplit(false);
						setTab(key === "interviews" || key === "sources" ? key : "career");
					}}
					variant="square"
				/>
			)}
			<Section data={data} tab={active} today={today} />
		</div>
	);
	const aside = (
		<>
			{shown.touches && (
				<DetailSection title="联系记录">
					<Section data={data} tab="touches" today={today} />
				</DetailSection>
			)}
			<DetailSection title="寻访清单">
				<Section data={data} tab="lists" today={today} />
			</DetailSection>
		</>
	);

	if (comparing)
		return (
			<div className="flex min-h-0 flex-1">
				<ScrollArea className="min-h-0 min-w-0 flex-1">
					<div className="flex flex-col gap-8 px-6 pt-6 pb-24">
						{main}
						{aside}
					</div>
				</ScrollArea>
				<div className="flex min-h-0 min-w-0 flex-1 border-border-secondary p-4 max-xl:hidden xl:border-s">
					<ResumePreview items={data.sources} />
				</div>
			</div>
		);
	return (
		<ScrollArea className="min-h-0 flex-1">
			<div className="mx-auto grid w-full max-w-(--container-profile) grid-cols-1 gap-8 px-6 pt-6 pb-24 lg:grid-cols-[minmax(0,1fr)_var(--container-profile-aside)] lg:items-start">
				{main}
				<aside aria-label="联系与清单" className="flex min-w-0 flex-col gap-8">
					{aside}
				</aside>
			</div>
		</ScrollArea>
	);
}

/** 概要，以及从清单打开时它下面那一块。 */
function Overview({
	data,
	today,
	scene,
}: {
	data: PersonData;
	today: string;
	scene?: PersonScene;
}) {
	const member =
		scene?.kind === "list"
			? data.lists.members.find((m) => m.id === scene.listId)
			: undefined;
	return (
		<>
			<PersonSummary
				owner={data.owner}
				person={data.person}
				sources={data.sources}
				today={today}
			/>
			{scene?.kind === "list" && member && (
				<ListScene
					canEdit={scene.canEdit}
					listId={scene.listId}
					member={member}
					person={data.person}
				/>
			)}
		</>
	);
}

/** 一个页签的内容；完整档案的右栏也用它画联系记录和寻访清单。 */
function Section({
	data,
	tab,
	today,
	scene,
}: {
	data: PersonData;
	tab: TabKey;
	today: string;
	scene?: PersonScene;
}): ReactNode {
	const { operate } = usePoolPermissions();
	const { person } = data;
	switch (tab) {
		case "career":
			return (
				<PersonCareer
					counted={scene?.kind === "search" ? scene.counted : undefined}
					educations={data.educations}
					hireDate={person.hireDate}
					timeline={data.timeline}
				/>
			);
		case "touches":
			return (
				<PersonTouches
					canRecord={operate && person.talentType === "外部候选人"}
					items={data.touches}
					today={today}
				/>
			);
		case "interviews":
			return <PersonInterviews items={data.interviews} />;
		case "sources":
			return <ResumeSources items={data.sources} />;
		case "lists":
			return (
				<PersonLists
					currentListId={scene?.kind === "list" ? scene.listId : undefined}
					currentTurnIds={scene?.kind === "search" ? scene.turnIds : undefined}
					data={data.lists}
					person={person.personId}
				/>
			);
	}
}
