import { useSyncExternalStore } from "react";
import type { OwnerMutation } from "#/kernel/candidates";
import type { Touch, TouchEntry } from "#/kernel/touch";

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
	return { needsConfirm: false as const, result: undefined };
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
const ownerCandidates = [
	{ id: "sample-admin", name: "演示管理员" },
	{ id: "colleague-1", name: "陈思琪（招聘HRBP）" },
];
export const loadOwnerCandidates = async () => ownerCandidates;
export const loadAssignees = async () => ownerCandidates;
export async function setPersonOwner({
	data: { mutation },
}: {
	data: { mutation: OwnerMutation };
}) {
	const changedIds =
		mutation.action === "assign" ? mutation.people : [mutation.personId];
	return {
		needsConfirm: false as const,
		result: { changedIds, skipped: 0, updated: changedIds.length },
	};
}
