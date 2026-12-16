import "@tanstack/react-start/server-only";
import { ownerActions } from "#/lib/candidates";
import { DENIED_REASON } from "../access";
import { changePersonOwner } from "../person-owners";
import {
	blocked,
	change,
	demand,
	type OpHandler,
	personLabel,
	protectedOwnerWarning,
} from "./ops-types";

export const setOwnerHandler: OpHandler<"set_owner"> = {
	ability: "pool:operate",
	guide:
		"set_owner 调整外部候选人的跟进人（mutation: claim 认领 / transfer 转交给 toUserId / release 释放 / assign 批量分配；对方 userId 用 list_assignees 查）",
	refs: ({ mutation }, actor) => {
		const people =
			mutation.action === "assign" ? mutation.people : [mutation.personId];
		const target =
			(mutation.action === "transfer" || mutation.action === "assign") &&
			mutation.toUserId !== null &&
			mutation.toUserId !== actor.id
				? { userId: mutation.toUserId, people }
				: null;
		return { people, assignee: target };
	},
	preview: (actor, facts, { mutation }) => {
		const operate = actor.abilities["pool:operate"];
		const viewer = { id: actor.id, admin: actor.admin, operate };
		const nameOf = (id: string | null) =>
			id === null
				? null
				: id === actor.id
					? actor.name
					: facts.assignees.get(id);
		if (mutation.action === "assign") {
			const target = `${mutation.people.length} 位候选人`;
			if (!operate) return blocked(target, DENIED_REASON["pool:operate"]);
			const to = nameOf(mutation.toUserId);
			if (to === undefined)
				return blocked(target, "对方账号不能接手外部候选人的跟进");
			let changed = 0;
			let held = 0;
			let missing = 0;
			let unseen = 0;
			const visibleToTarget =
				mutation.toUserId !== null && mutation.toUserId !== actor.id
					? facts.targetVisible.get(mutation.toUserId)
					: null;
			for (const id of new Set(mutation.people)) {
				const p = facts.people.get(id);
				if (!p?.contactable) missing++;
				else if (visibleToTarget && !visibleToTarget.has(id)) unseen++;
				else if (p.ownerId === mutation.toUserId) continue;
				else if (!actor.admin && p.ownerId !== actor.id && p.ownerProtected)
					held++;
				else changed++;
			}
			const notes = [
				missing && `${missing} 人找不到或不能分配`,
				unseen && `${unseen} 人对方无权查看，会跳过`,
				held && `${held} 人在他人跟进保护期内，会跳过`,
			].filter(Boolean);
			return {
				status: "ready",
				target,
				diff: changed ? change("跟进人", `${changed} 人`, to ?? "无") : [],
				warning: notes.length ? notes.join("，") : undefined,
			};
		}
		const p = facts.people.get(mutation.personId);
		const target = p ? personLabel(p) : mutation.personId;
		if (!operate) return blocked(target, DENIED_REASON["pool:operate"]);
		if (!p?.contactable) return blocked(target, "找不到可分配跟进人的候选人");
		const can = ownerActions(
			{ external: true, ownerId: p.ownerId, ownerProtected: p.ownerProtected },
			viewer,
		);
		const before = p.ownerName || null;
		switch (mutation.action) {
			case "claim": {
				if (p.ownerId === actor.id)
					return { status: "ready", target, diff: [], warning: "你已是跟进人" };
				const diff = change("跟进人", before, actor.name);
				if (can.claim === "confirm" && !mutation.confirmTakeover)
					return {
						status: "needs_confirm",
						target,
						diff,
						warning: protectedOwnerWarning(p.ownerName),
					};
				return { status: "ready", target, diff };
			}
			case "transfer": {
				if (!can.canTransfer)
					return blocked(target, "仅当前跟进人或管理员可以转交跟进");
				const to = nameOf(mutation.toUserId);
				if (to === undefined || to === null)
					return blocked(target, "对方账号不能接手外部候选人的跟进");
				if (
					mutation.toUserId !== actor.id &&
					!facts.targetVisible.get(mutation.toUserId)?.has(p.personId)
				)
					return blocked(target, "目标账号无权查看该候选人");
				const diff = change("跟进人", before, to);
				return {
					status: "ready",
					target,
					diff,
					warning: diff.length ? undefined : "跟进人没有变化",
				};
			}
			case "release":
				if (!can.canRelease)
					return blocked(target, "仅当前跟进人或管理员可以释放跟进");
				return {
					status: "ready",
					target,
					diff: change("跟进人", before, null),
				};
		}
	},
	apply: async (actor, op) => {
		demand(actor, "pool:operate");
		const { updated, skipped, changedIds } = await changePersonOwner(
			actor.id,
			op.mutation,
		);
		return {
			status: updated ? "applied" : "skipped",
			message: `调整 ${updated} 人${skipped ? `，跳过 ${skipped} 人` : ""}`,
			people: changedIds,
		};
	},
};
