import "@tanstack/react-start/server-only";
import {
	ownerActions,
	protectedOwnerWarning,
	takeoverNeedsConfirm,
} from "#/kernel/candidates";
import { TOUCH_INTENTS } from "#/kernel/touch";
import {
	AMBIGUOUS_DRAFT,
	COMMAND_LABEL,
	copilotRecordTouchOp,
	copilotSetOwnerOp,
	deleteSourceOp,
	deleteTouchOp,
	recordTouchOp,
	reviseTouchOp,
	setOwnerOp,
} from "#/kernel/workspace-ops";
import { wakeIngestionJob } from "#/platform/jobs/queue";
import { defineCommand } from "../registry";
import { blocked, change, personLabel } from "../verdict";
import { removeSource } from "./candidates";
import { changePersonOwner } from "./person-owners";
import { addTouch, changeTouch } from "./person-touches";

export const recordTouch = defineCommand({
	kind: "record_touch",
	label: COMMAND_LABEL.record_touch,
	module: "pool",
	ability: "pool:operate",
	effect: "mutate",
	channels: ["ui", "copilot", "mcp"],
	audit: "batch",
	input: (channel) =>
		channel === "copilot" ? copilotRecordTouchOp : recordTouchOp,
	ambiguousDraft: AMBIGUOUS_DRAFT.record_touch,
	guide: (channel) =>
		channel === "copilot"
			? `record_touch 登记一次联系（personId、touch{touched,intent,nextFollowUp,notes}；intent 只能是 ${TOUCH_INTENTS.join("、")} 或 null；对方已有别的跟进人且用户明确要接手时加 takeover: "direct"）`
			: `record_touch 登记一次联系（personId、touch{touched,intent,nextFollowUp,notes}；intent 只能是 ${TOUCH_INTENTS.join("、")} 或 null；接管跟进时加 takeover: direct|confirm）`,
	refs: (op) => ({ people: [op.personId] }),
	target: (facts, op) => {
		const p = facts.people.get(op.personId);
		return p ? personLabel(p) : op.personId;
	},
	plan: (actor, facts, op, target) => {
		const p = facts.people.get(op.personId);
		if (!p) return blocked(target, "找不到这位人员");
		if (!p.contactable)
			return blocked(
				target,
				p.talentType === "在职员工"
					? "在职员工不登记联系"
					: "这位人员不能登记联系",
			);
		const { touch } = op;
		const diff = [
			...change("联系日期", null, touch.touched),
			...(touch.intent ? change("求职意向", p.touchIntent, touch.intent) : []),
			...(touch.nextFollowUp
				? change("下次跟进", p.nextFollowUpAt, touch.nextFollowUp)
				: []),
			...change("联系备注", null, touch.notes || null),
		];
		if (p.ownerId === null)
			return {
				status: "ready",
				target,
				diff: [...diff, ...change("跟进人", null, actor.name)],
			};
		if (p.ownerId === actor.id) return { status: "ready", target, diff };
		if (!op.takeover)
			return {
				status: "ready",
				target,
				diff,
				warning: `跟进人仍是 ${p.ownerName}`,
			};
		const takeover = [...diff, ...change("跟进人", p.ownerName, actor.name)];
		if (op.takeover !== "confirm" && takeoverNeedsConfirm(p, actor))
			return {
				status: "needs_confirm",
				target,
				diff: takeover,
				warning: protectedOwnerWarning(p.ownerName),
			};
		return {
			status: "ready",
			target,
			diff: takeover,
			warning: `将从 ${p.ownerName} 手中接管跟进`,
		};
	},
	commit: async (actor, op) => {
		await addTouch(actor.id, op.personId, op.touch, op.takeover);
		return {
			status: "applied",
			message: "已登记联系",
			people: [op.personId],
			result: undefined,
		};
	},
});

export const reviseTouch = defineCommand({
	kind: "revise_touch",
	label: COMMAND_LABEL.revise_touch,
	module: "pool",
	ability: "pool:operate",
	effect: "mutate",
	channels: ["ui", "copilot", "mcp"],
	audit: "batch",
	input: reviseTouchOp,
	guide:
		"revise_touch 修改自己登记过的联系（touchId 取自人员资料里 canEdit 为真的记录、touch）",
	refs: (op) => ({ touches: [op.touchId] }),
	target: (facts, op) => {
		const found = facts.touches.get(op.touchId);
		const p = found ? facts.people.get(found.personId) : undefined;
		return p ? `${personLabel(p)}的联系记录` : `联系记录 ${op.touchId}`;
	},
	plan: (_actor, facts, op, target) => {
		const found = facts.touches.get(op.touchId);
		if (!found) return blocked(target, "找不到可修改的联系记录");
		const before = found.touch;
		const after = op.touch;
		return {
			status: "ready",
			target,
			diff: [
				...change("联系日期", before.touched, after.touched),
				...change("求职意向", before.intent, after.intent),
				...change("下次跟进", before.nextFollowUp, after.nextFollowUp),
				...change("联系备注", before.notes || null, after.notes || null),
			],
		};
	},
	commit: async (actor, op) => {
		const personId = await changeTouch(actor.id, op.touchId, op.touch);
		return {
			status: "applied",
			message: "已修改联系记录",
			people: [personId],
			result: personId,
		};
	},
});

export const deleteTouch = defineCommand({
	kind: "delete_touch",
	label: COMMAND_LABEL.delete_touch,
	module: "pool",
	ability: "pool:operate",
	effect: "destructive",
	channels: ["ui"],
	audit: "none",
	input: deleteTouchOp,
	commit: async (actor, op) => {
		const personId = await changeTouch(actor.id, op.touchId, null);
		return {
			status: "applied",
			message: "已删除联系记录",
			people: [personId],
			result: personId,
		};
	},
});

export const setOwner = defineCommand({
	kind: "set_owner",
	label: COMMAND_LABEL.set_owner,
	module: "pool",
	ability: "pool:operate",
	effect: "mutate",
	channels: ["ui", "copilot", "mcp"],
	audit: "batch",
	input: (channel) => (channel === "copilot" ? copilotSetOwnerOp : setOwnerOp),
	ambiguousDraft: AMBIGUOUS_DRAFT.set_owner,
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
	target: (facts, { mutation }) => {
		if (mutation.action === "assign")
			return `${mutation.people.length} 位候选人`;
		const p = facts.people.get(mutation.personId);
		return p ? personLabel(p) : mutation.personId;
	},
	plan: (actor, facts, { mutation }, target) => {
		const nameOf = (id: string | null) =>
			id === null
				? null
				: id === actor.id
					? actor.name
					: facts.assignees.get(id);
		if (mutation.action === "assign") {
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
				else if (takeoverNeedsConfirm(p, actor)) held++;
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
		if (!p?.contactable) return blocked(target, "找不到可分配跟进人的候选人");
		const can = ownerActions(
			{ external: true, ownerId: p.ownerId, ownerProtected: p.ownerProtected },
			{ id: actor.id, admin: actor.admin, operate: true },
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
	commit: async (actor, op) => {
		const result = await changePersonOwner(actor.id, op.mutation);
		const { updated, skipped, changedIds } = result;
		return {
			status: updated ? "applied" : "skipped",
			message: `调整 ${updated} 人${skipped ? `，跳过 ${skipped} 人` : ""}`,
			people: changedIds,
			result,
		};
	},
});

export const deleteSource = defineCommand({
	kind: "delete_source",
	label: COMMAND_LABEL.delete_source,
	module: "pool",
	ability: "pool:operate",
	effect: "destructive",
	channels: ["ui"],
	audit: "transactional",
	input: deleteSourceOp,
	commit: async (actor, op) => {
		const { needsDerive } = await removeSource(actor.id, op.sourceId);
		await wakeIngestionJob("resume-import");
		if (needsDerive) await wakeIngestionJob("derive");
		return {
			status: "applied",
			message: "已删除这份资料",
			people: [],
			result: undefined,
		};
	},
});

export const POOL_COMMANDS = {
	record_touch: recordTouch,
	revise_touch: reviseTouch,
	delete_touch: deleteTouch,
	set_owner: setOwner,
	delete_source: deleteSource,
};
