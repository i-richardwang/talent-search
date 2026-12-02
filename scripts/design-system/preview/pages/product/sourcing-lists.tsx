import { SourcingFunnelOverview } from "#/components/operations-overview";
import { PersonLists } from "#/components/person-lists";
import { CollectToList, ListEditor } from "#/components/sourcing-list-actions";
import { SourcingListCard } from "#/components/sourcing-list-card";
import { emptyStageCounts } from "#/lib/sourcing-list";
import { ListWorkspace } from "#/routes/lists/$listId/-list-workspace";
import { DocPage } from "../../kit/page";
import { Routed } from "../../routed";
import { sampleMember, useSampleLists } from "../../samples/sourcing";

export function SourcingListsPage() {
	const lists = useSampleLists();
	const list = lists.find((l) => l.id === "sample-list") ?? lists[0];
	if (!list)
		return (
			<Routed>
				<ListEditor done={async () => {}} />
			</Routed>
		);
	const member = {
		...sampleMember,
		stage: list.stages[sampleMember.personId] ?? sampleMember.stage,
		note: list.notes[sampleMember.personId] ?? "",
	};
	return (
		<Routed url="/lists/sample-list">
			<DocPage
				sections={[
					{
						id: "overview",
						title: "寻访转化漏斗与共享清单卡片",
						children: (
							<div className="flex flex-col gap-4">
								<SourcingFunnelOverview
									funnel={{
										activeLists: 3,
										totalMemberships: 14,
										totalUniquePeople: 10,
										membershipsByStage: {
											待评估: 4,
											待联系: 3,
											沟通中: 3,
											面试中: 2,
											已转化: 1,
											暂缓: 1,
										},
										uniquePeopleByStage: {
											待评估: 4,
											待联系: 3,
											沟通中: 3,
											面试中: 2,
											已转化: 1,
											暂缓: 1,
										},
									}}
								/>
								<div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
									<SourcingListCard
										list={{
											id: "sample-list",
											name: "平台技术负责人",
											description: "承担平台研发与团队建设",
											members: 5,
											inProgress: 2,
											converted: 1,
											dueFollow: 1,
											visibility: "private",
											isOwner: true,
										}}
									/>
									<SourcingListCard
										list={{
											id: "other",
											name: "IBG 算法核心岗位联合寻访",
											description: "技术中心大模型与推荐算法核心岗位联合寻访",
											members: 7,
											inProgress: 2,
											converted: 1,
											dueFollow: 2,
											visibility: "org",
											orgPath: "示例科技>技术中心",
											ownerName: "陈思琪（招聘HRBP）",
											isOwner: false,
										}}
									/>
								</div>
							</div>
						),
					},
					{
						id: "workspace",
						title: "清单与成员",
						children: (
							<ListWorkspace
								funnel={{
									total: Number(sampleMember.personId in list.notes),
									internal: 0,
									external: Number(sampleMember.personId in list.notes),
									dueFollow: 0,
									inProgress: list.inProgress,
									converted: list.converted,
									stageCounts: {
										...emptyStageCounts(),
										[member.stage]: Number(sampleMember.personId in list.notes),
									},
									byIntent:
										sampleMember.personId in list.notes
											? { [sampleMember.intent]: 1 }
											: {},
								}}
								list={list}
								table={{
									rows: sampleMember.personId in list.notes ? [member] : [],
									page: 1,
									pages: 1,
									from: 1,
									total: Number(sampleMember.personId in list.notes),
								}}
								external
								search={{}}
							/>
						),
					},
					{
						id: "matches",
						title: "人员档案中的清单与需求",
						children: (
							<>
								<CollectToList people={[member.personId]} />
								<PersonLists
									currentTurnIds={["sample-turn"]}
									person={member.personId}
									data={{
										members: lists
											.filter((l) => member.personId in l.notes)
											.map((l) => ({
												id: l.id,
												name: l.name,
												stage: member.stage,
												visibility: l.visibility,
												isOwner: l.isOwner,
											})),
										matches: [
											{
												listId: list.id,
												listName: list.name,
												turnId: "sample-turn",
												status: "matched",
												labels: ["平台研发"],
												inList: member.personId in list.notes,
											},
											{
												listId: "other",
												listName: "技术团队储备",
												turnId: "sample-other",
												status: "candidate",
												labels: ["团队建设"],
												inList: lists.some(
													(l) => l.id === "other" && member.personId in l.notes,
												),
											},
										],
									}}
								/>
							</>
						),
					},
				]}
			/>
		</Routed>
	);
}
