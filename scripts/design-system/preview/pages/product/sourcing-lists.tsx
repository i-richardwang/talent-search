import { PersonLists } from "#/components/person-lists";
import { ListWorkspace } from "#/routes/lists/$listId/-list-workspace";
import { DocPage } from "../../kit/page";
import { Routed } from "../../routed";

const list = {
	id: "sample-list",
	name: "平台技术负责人",
	brief: "承担平台研发与团队建设",
	status: "active" as const,
	members: 1,
	root: "sample-root",
	turn: "sample-turn",
	title: "有平台研发经历",
	hasConditions: true,
};
const member = {
	personId: "sample-person",
	empId: null,
	accessKey: "",
	name: "林示例",
	dept: "",
	title: "平台工程师",
	level: "",
	talentType: "外部候选人",
	recentCompany: "示例科技",
	intent: "开放可聊",
	touched: "2026-11-18",
	follow: "2026-12-01",
	note: "下次讨论岗位方向",
	added: "2026-11-19",
};
export function SourcingListsPage() {
	return (
		<Routed url="/lists/sample-list">
			<DocPage
				sections={[
					{
						id: "workspace",
						title: "清单与成员",
						children: (
							<ListWorkspace
								list={list}
								table={{ rows: [member], page: 1, pages: 1, from: 1, total: 1 }}
								external
								search={{}}
							/>
						),
					},
					{
						id: "matches",
						title: "人员档案中的清单与需求",
						children: (
							<PersonLists
								currentTurnId="sample-turn"
								person={member.personId}
								data={{
									members: [{ id: list.id, name: list.name }],
									matches: [
										{
											listId: list.id,
											listName: list.name,
											turnId: "sample-turn",
											status: "matched",
											labels: ["平台研发"],
											inList: true,
										},
										{
											listId: "other",
											listName: "技术团队储备",
											turnId: "sample-other",
											status: "candidate",
											labels: ["团队建设"],
											inList: false,
										},
									],
								}}
							/>
						),
					},
				]}
			/>
		</Routed>
	);
}
