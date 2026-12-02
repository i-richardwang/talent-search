import { useSyncExternalStore } from "react";
import {
	emptyStageCounts,
	type ListMutation,
	type ListStatus,
	type ListVisibility,
	type MemberStage,
} from "#/lib/sourcing-list";
import { ORG_TREE } from "./admin";

const initialList = {
	id: "sample-list",
	name: "平台技术负责人",
	brief: "承担平台研发与团队建设",
	status: "active" as const,
	visibility: "private" as ListVisibility,
	orgPath: null as string | null,
	ownerName: "演示管理员",
	isOwner: true,
	members: 1,
	inProgress: 0,
	advanced: 0,
	dueFollow: 1,
	stageCounts: { ...emptyStageCounts(), 待评估: 1 },
	root: "sample-root",
	turn: "sample-turn",
	title: "有平台研发经历",
	canEditMembers: true,
	canRemoveMembers: true,
	criteriaLabels: ["平台研发"],
	hasConditions: true,
};
export const sampleMember = {
	personId: "sample-person",
	empId: null,
	accessKey: "",
	name: "林示例",
	dept: "",
	title: "平台工程师",
	level: "",
	talentType: "外部候选人",
	recentCompany: "示例科技",
	ownerId: null as string | null,
	ownerName: "",
	ownerProtected: false,
	intent: "开放可聊",
	touched: "2026-11-18",
	follow: "2026-12-01",
	stage: "待评估" as MemberStage,
	note: "下次讨论岗位方向",
	updatedByName: "",
	added: "2026-11-19",
};

type SampleList = Omit<typeof initialList, "status" | "root" | "turn"> & {
	status: ListStatus;
	root: string | null;
	turn: string | null;
	notes: Record<string, string>;
	stages: Record<string, MemberStage>;
};
const choices = Array.from({ length: 20 }, (_, i) => ({
	id: i === 0 ? "sample-root" : `sample-root-${i}`,
	title: i === 0 ? initialList.title : `研发岗位需求 ${i}`,
}));
let lists: SampleList[] = [
	{
		...initialList,
		notes: { [sampleMember.personId]: sampleMember.note },
		stages: { [sampleMember.personId]: sampleMember.stage },
	},
	{
		...initialList,
		id: "other",
		name: "技术团队储备",
		visibility: "org",
		orgPath: "示例科技>技术中心",
		ownerName: "陈思琪（招聘HRBP）",
		isOwner: false,
		members: 0,
		dueFollow: 0,
		stageCounts: emptyStageCounts(),
		notes: {},
		stages: {},
	},
];
const listeners = new Set<() => void>();
function subscribe(fn: () => void) {
	listeners.add(fn);
	return () => {
		listeners.delete(fn);
	};
}
const snapshot = () => lists;
export function useSampleLists() {
	return useSyncExternalStore(subscribe, snapshot, snapshot);
}
export const loadChoices = async () => [...choices];
export const loadLists = async () => lists;
export const loadListOrganizations = async () => ORG_TREE;
export async function saveList({ data }: { data: ListMutation }) {
	const id = data.action === "create" ? crypto.randomUUID() : data.list;
	const previous = lists.find((l) => l.id === id);
	const list: SampleList = {
		...initialList,
		...previous,
		id,
		notes: { ...previous?.notes },
		stages: { ...previous?.stages },
	};
	let added = 0,
		existing = 0;
	if (data.action === "create" || data.action === "edit") {
		list.name = data.name;
		list.brief = data.brief;
		if (data.visibility !== undefined) list.visibility = data.visibility;
		if (data.orgPath !== undefined) list.orgPath = data.orgPath;
	}
	if ("root" in data) {
		list.root = data.root;
		list.turn = data.root;
		list.title = choices.find((c) => c.id === data.root)?.title ?? "";
		list.hasConditions = Boolean(data.root);
	}
	if ("people" in data)
		for (const person of data.people) {
			if (person in list.notes) existing++;
			else {
				list.notes[person] = "";
				list.stages[person] = "待评估";
				added++;
			}
		}
	if (data.action === "note") list.notes[data.person] = data.note;
	if (data.action === "stage") list.stages[data.person] = data.stage;
	if (data.action === "remove") {
		delete list.notes[data.person];
		delete list.stages[data.person];
	}
	if (data.action === "status") list.status = data.status;
	const stageCounts = emptyStageCounts();
	for (const person of Object.keys(list.notes)) {
		const stage = list.stages[person] ?? "待评估";
		stageCounts[stage] += 1;
	}
	list.stageCounts = stageCounts;
	list.inProgress = stageCounts.跟进中;
	list.advanced = stageCounts.已推进;
	list.members = Object.keys(list.notes).length;
	lists = lists.filter((l) => l.id !== id);
	if (data.action !== "delete") lists = [list, ...lists];
	for (const notify of listeners) notify();
	return { list: id, added, existing, skipped: 0 };
}
