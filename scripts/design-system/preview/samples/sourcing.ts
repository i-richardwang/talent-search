import { useSyncExternalStore } from "react";
import type {
	ListStatus,
	ListVisibility,
	MemberStage,
} from "#/kernel/sourcing-list";
import type { SourcingCommand } from "#/kernel/workspace-ops";
import { ORG_TREE } from "./admin";

const initialList = {
	id: "sample-list",
	name: "平台技术负责人",
	brief: "承担平台研发与团队建设",
	status: "active" as const,
	visibility: "private" as ListVisibility,
	orgPath: null as string | null,
	isOwner: true,
	members: 1,
	root: "sample-root",
	turn: "sample-turn",
	title: "有平台研发经历",
	canEditMembers: true,
	canRemoveMembers: true,
};
export const sampleMember = {
	personId: "sample-person",
	name: "林示例",
	talentType: "外部候选人",
	curDept: "",
	curTitle: "",
	curLevel: "",
	recentCompany: "示例科技",
	recentTitle: "平台工程师",
	ownerId: null as string | null,
	ownerName: "",
	ownerProtected: false,
	touchIntent: "开放可聊",
	lastTouchedAt: "2026-11-18",
	nextFollowUpAt: "2026-12-01",
	stage: "待评估" as MemberStage,
	note: "下次讨论岗位方向",
	updatedByName: "",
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
		isOwner: false,
		members: 0,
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
export const loadMyOrganizations = async () => ORG_TREE;
export async function saveList({ data }: { data: SourcingCommand }) {
	const id = data.kind === "create_list" ? crypto.randomUUID() : data.listId;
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
	const join = (person: string) => {
		if (person in list.notes) existing++;
		else {
			list.notes[person] = "";
			list.stages[person] = "待评估";
			added++;
		}
	};
	if (data.kind === "create_list" || data.kind === "list_update") {
		if (data.name !== undefined) list.name = data.name;
		if (data.brief !== undefined) list.brief = data.brief;
		if (data.visibility !== undefined) list.visibility = data.visibility;
		if (data.orgPath !== undefined) list.orgPath = data.orgPath;
		if (data.root !== undefined) {
			list.root = data.root;
			list.turn = data.root;
			list.title = choices.find((c) => c.id === data.root)?.title ?? "";
		}
	}
	if (data.kind === "create_list")
		for (const member of data.members ?? []) join(member.personId);
	if (data.kind === "list_add_people")
		for (const person of data.people) join(person);
	if (data.kind === "list_upsert_member") {
		if (!(data.personId in list.notes)) join(data.personId);
		if (data.note !== undefined) list.notes[data.personId] = data.note;
		if (data.stage !== undefined) list.stages[data.personId] = data.stage;
	}
	if (data.kind === "list_remove_member") {
		delete list.notes[data.personId];
		delete list.stages[data.personId];
	}
	if (data.kind === "list_set_status") list.status = data.status;
	list.members = Object.keys(list.notes).length;
	lists = lists.filter((l) => l.id !== id);
	if (data.kind !== "delete_list") lists = [list, ...lists];
	for (const notify of listeners) notify();
	return { list: id, added, existing, skipped: 0 };
}
