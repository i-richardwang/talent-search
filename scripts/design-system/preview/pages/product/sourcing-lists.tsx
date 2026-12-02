import { PersonLists } from "#/components/person-lists";
import { CollectToList, ListEditor } from "#/components/sourcing-list-actions";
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
		note: list.notes[sampleMember.personId] ?? "",
	};
	return (
		<Routed url="/lists/sample-list">
			<DocPage
				sections={[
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
									inProgress: 0,
									converted: 0,
									stageCounts: {
										...emptyStageCounts(),
										待评估: Number(sampleMember.personId in list.notes),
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
