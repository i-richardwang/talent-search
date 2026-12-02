import { useSyncExternalStore } from "react";
import type { Touch } from "#/ingestion/touch";
import type { OwnerMutation } from "#/lib/talent-pool";
import type { OperationsOverview } from "#/server/operations";
import type { TouchEntry } from "#/server/person-touches";

let touches: TouchEntry[] = [
	{
		id: 2,
		author: "演示管理员",
		created: "2026-11-18",
		canEdit: true,
		touch: {
			touched: "2026-11-18",
			intent: "开放可聊",
			nextFollowUp: "2026-12-20",
			notes:
				"电话沟通了推荐排序团队的业务方向，对方目前稳定，年底拿完年终奖后可约正式面试。",
		},
	},
	{
		id: 1,
		author: "同事甲",
		created: "2026-08-10",
		canEdit: false,
		touch: {
			touched: "2026-08-10",
			intent: "暂不看机会",
			nextFollowUp: null,
			notes: "首次加微信建立联系，当前刚接手新项目，暂不考虑外部机会。",
		},
	},
];

const listeners = new Set<() => void>();
function subscribe(fn: () => void) {
	listeners.add(fn);
	return () => {
		listeners.delete(fn);
	};
}
const snapshot = () => touches;
export function useSampleTouches() {
	return useSyncExternalStore(subscribe, snapshot, snapshot);
}
export async function draftTouch({
	data,
}: {
	data: { text: string; today: string };
}) {
	return { notes: data.text, touched: data.today };
}
export async function recordTouch({ data }: { data: { touch: Touch } }) {
	touches = [
		{
			id: Date.now(),
			author: "演示管理员",
			created: data.touch.touched ?? new Date().toISOString().slice(0, 10),
			canEdit: true,
			touch: data.touch,
		},
		...touches,
	];
	for (const notify of listeners) notify();
}
export async function reviseTouch({
	data,
}: {
	data: { id: number; touch: Touch | null };
}) {
	touches = touches.flatMap((t) =>
		t.id !== data.id ? [t] : data.touch ? [{ ...t, touch: data.touch }] : [],
	);
	for (const notify of listeners) notify();
}
const pools = [
	{ id: "external", name: "外部人才池" },
	{ id: "tech-reserve", name: "技术中心储备池" },
];
export const poolOptions = async () => pools;
const members = new Map<string, Set<string>>();
export async function addMember({
	data,
}: {
	data: { pool: string; people: string[] };
}) {
	const inPool = members.get(data.pool) ?? new Set<string>();
	const before = inPool.size;
	for (const person of data.people) inPool.add(person);
	members.set(data.pool, inPool);
	const added = inPool.size - before;
	return { added, existing: data.people.length - added, skipped: 0 };
}

const ownerCandidates = [
	{ id: "sample-admin", name: "演示管理员" },
	{ id: "colleague-1", name: "陈思琪（招聘HRBP）" },
];
export const loadOwnerCandidates = async () => ownerCandidates;
export async function setPersonOwner({ data }: { data: OwnerMutation }) {
	if (data.action === "release") return { ownerId: null, ownerName: "" };
	if (data.action === "transfer") {
		const target = ownerCandidates.find((c) => c.id === data.toUserId);
		return {
			ownerId: target?.id ?? data.toUserId,
			ownerName: target?.name ?? "",
		};
	}
	return { ownerId: "sample-admin", ownerName: "演示管理员" };
}
export const loadOperationsOverview =
	async (): Promise<OperationsOverview> => ({
		coverage: {
			totalPeople: 49,
			employees: 29,
			externalPeople: 20,
			byRecruitment: { 社招: 13, 校招: 2, 主动寻访: 4, 实习: 1 },
			withInterviews: 4,
			withEvaluations: 3,
		},
		outreach: {
			assignedOwners: 8,
			contacted: 14,
			dueFollow: 4,
			byIntent: { 推进中: 3, 积极看机会: 4, 开放可聊: 5, 未触达: 6 },
		},
		funnel: {
			activeLists: 4,
			totalMemberships: 18,
			totalUniquePeople: 12,
			membershipsByStage: {
				待评估: 6,
				待联系: 4,
				沟通中: 3,
				面试中: 3,
				已转化: 1,
				暂缓: 1,
			},
			uniquePeopleByStage: {
				待评估: 5,
				待联系: 3,
				沟通中: 3,
				面试中: 2,
				已转化: 1,
				暂缓: 1,
			},
		},
	});
