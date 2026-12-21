import { Columns2Icon } from "lucide-react";
import { type ReactNode, useState } from "react";
import type { TouchEntry } from "#/capabilities/pool/person-touches";
import type { ResumeSource } from "#/capabilities/pool/resume-files";
import type { PersonDetail as PersonDetailData } from "#/capabilities/search/result";
import type { PersonListData } from "#/capabilities/sourcing/lists";
import { DetailSection } from "./detail-drawer";
import { PersonCareer } from "./person-career";
import { PersonInterviews } from "./person-interviews";
import { ListScene, PersonLists } from "./person-lists";
import { PersonSummary } from "./person-summary";
import { PersonTouches } from "./person-touches";
import { ResumePreview, ResumeSources, resumeFiles } from "./resume-sources";
import type { NamedVerification } from "./search-verification";
import { Button } from "./ui/button";
import { ScrollArea } from "./ui/scroll-area";
import { Tabs } from "./ui/tabs";
import { useViewerPermissions } from "./viewer-permissions";
import { usePublishWorkspaceContext } from "./workspace-context";

export type PersonData = PersonDetailData & {
	sources: ResumeSource[];
	touches: TouchEntry[];
	lists: PersonListData;
};

export type PersonScene =
	| {
			kind: "list";
			listId: string;
			canEdit: boolean;
	  }
	| {
			kind: "search";
			counted: ReadonlySet<number>;
			verification?: NamedVerification[];
			/** 当前搜索链的全部轮次 ID，用于隐藏指向本搜索的「去搜索里确认」链接。 */
			turnIds: readonly string[];
	  };

function usePublishViewing({ person }: PersonData) {
	usePublishWorkspaceContext(
		{ personId: person.personId, personName: person.name },
		"overlay",
	);
}

type TabKey = "career" | "touches" | "interviews" | "sources" | "lists";

function tabsOf(data: PersonData) {
	const external = data.person.talentType === "外部候选人";
	return {
		touches: external || data.touches.length > 0,
		interviews: data.interviews.length > 0,
		sources: external || data.sources.length > 0,
	};
}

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
	usePublishViewing(data);
	const { abilities } = useViewerPermissions();
	const shown = tabsOf(data);
	const items: { key: TabKey; label: string }[] = [
		{ key: "career", label: "履历" },
		...(shown.touches ? [{ key: "touches" as const, label: "联系记录" }] : []),
		...(shown.interviews
			? [{ key: "interviews" as const, label: "面试记录" }]
			: []),
		...(shown.sources ? [{ key: "sources" as const, label: "简历原件" }] : []),
		...(abilities["list:read"]
			? [{ key: "lists" as const, label: "寻访清单" }]
			: []),
	];
	const active = items.some((item) => item.key === tab) ? tab : "career";
	return (
		<div className="flex min-w-0 flex-col gap-4">
			<Overview data={data} scene={scene} today={today} />
			{items.length > 1 && (
				<Tabs
					activeKey={active}
					items={items}
					onChange={(key) => setTab(key as TabKey)}
					variant="square"
				/>
			)}
			<Section data={data} scene={scene} tab={active} today={today} />
		</div>
	);
}

export function PersonProfile({
	data,
	today,
}: {
	data: PersonData;
	today: string;
}) {
	const [tab, setTab] = useState<"career" | "interviews" | "sources">("career");
	const [split, setSplit] = useState(false);
	usePublishViewing(data);
	const { abilities } = useViewerPermissions();
	const shown = tabsOf(data);
	const lists = abilities["list:read"];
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
			{items.length > 1 && (
				<Tabs
					activeKey={active}
					extra={
						active === "career" &&
						files.length > 0 && (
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
	const aside = (shown.touches || lists) && (
		<>
			{shown.touches && (
				<DetailSection title="联系记录">
					<Section data={data} tab="touches" today={today} />
				</DetailSection>
			)}
			{lists && (
				<DetailSection title="寻访清单">
					<Section data={data} tab="lists" today={today} />
				</DetailSection>
			)}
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
	if (!aside)
		return (
			<ScrollArea className="min-h-0 flex-1">
				<div className="mx-auto w-full max-w-page px-6 pt-6 pb-24">{main}</div>
			</ScrollArea>
		);
	return (
		<ScrollArea className="min-h-0 flex-1">
			<div className="mx-auto grid w-full max-w-(--container-profile) grid-cols-1 gap-8 px-6 pt-6 pb-24 lg:grid-cols-[minmax(0,1fr)_var(--container-profile-aside)] lg:items-start">
				{main}
				<aside
					aria-label={
						shown.touches ? (lists ? "联系与清单" : "联系记录") : "寻访清单"
					}
					className="flex min-w-0 flex-col gap-8"
				>
					{aside}
				</aside>
			</div>
		</ScrollArea>
	);
}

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
	const { abilities } = useViewerPermissions();
	const { person } = data;
	switch (tab) {
		case "career":
			return (
				<PersonCareer
					verification={
						scene?.kind === "search" ? scene.verification : undefined
					}
					counted={scene?.kind === "search" ? scene.counted : undefined}
					educations={data.educations}
					hireDate={person.hireDate}
					timeline={data.timeline}
				/>
			);
		case "touches":
			return (
				<PersonTouches
					canRecord={
						abilities["pool:operate"] && person.talentType === "外部候选人"
					}
					items={data.touches}
					today={today}
				/>
			);
		case "interviews":
			return <PersonInterviews items={data.interviews} />;
		case "sources":
			return (
				<ResumeSources
					external={person.talentType === "外部候选人"}
					items={data.sources}
				/>
			);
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
