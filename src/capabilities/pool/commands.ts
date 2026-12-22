import "@tanstack/react-start/server-only";
import { pruneOrphanPhrases } from "#/capabilities/corpus/phrases";
import { protectedOwnerWarning } from "#/kernel/candidates";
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
import { personLabelIn } from "../people/cards";
import { defineCommand, type ExecuteOptions } from "../registry";
import { change, targeting } from "../verdict";
import { removeSourceIn } from "./candidates";
import { changePersonOwnerIn } from "./person-owners";
import { changeTouchIn, recordTouchIn } from "./person-touches";

/**
 * 保护期内的接管没有逐项确认时：预检照样试做，后面的操作才看得到确认之后的状态；
 * 执行时只有用户对着一致的预检确认过才生效。
 */
const onProtected = ({ mode, approvedTakeover }: ExecuteOptions) =>
	mode === "preview" || approvedTakeover ? "apply" : "refuse";

const awaitsConfirm = (
	confirm: string | null,
	{ mode, approvedTakeover }: ExecuteOptions,
): confirm is string =>
	confirm !== null && !(mode === "commit" && approvedTakeover);

export const recordTouch = defineCommand({
	kind: "record_touch",
	label: COMMAND_LABEL.record_touch,
	module: "pool",
	ability: "pool:operate",
	effect: "mutate",
	channels: ["ui", "copilot", "mcp"],
	input: (channel) => (channel === "ui" ? recordTouchOp : copilotRecordTouchOp),
	ambiguousDraft: AMBIGUOUS_DRAFT.record_touch,
	guide: `record_touch 登记一次联系（personId、touch{touched,intent,nextFollowUp,notes}；intent 只能是 ${TOUCH_INTENTS.join("、")} 或 null；对方已有别的跟进人且用户明确要接手时加 takeover: "direct"）`,
	execute: async (tx, actor, op, options) => {
		const target = await personLabelIn(tx, actor.id, op.personId);
		return targeting(target, async () => {
			const { subject, owner, confirm } = await recordTouchIn(
				tx,
				actor.id,
				op.personId,
				op.touch,
				op.takeover,
				onProtected(options),
			);
			const { touch } = op;
			const effect = {
				target,
				diff: [
					...change("联系日期", null, touch.touched),
					...(touch.intent
						? change("求职意向", subject.touchIntent || null, touch.intent)
						: []),
					...(touch.nextFollowUp
						? change("下次跟进", subject.nextFollowUpAt, touch.nextFollowUp)
						: []),
					...change("联系备注", null, touch.notes || null),
					...(owner === "kept"
						? []
						: change("跟进人", subject.ownerName || null, actor.name)),
				],
				people: [op.personId],
			};
			if (awaitsConfirm(confirm, options))
				return {
					status: "needs_confirm",
					...effect,
					reason: protectedOwnerWarning(confirm),
				};
			return {
				status: "applied",
				...effect,
				warning:
					owner === "taken"
						? `将从 ${subject.ownerName} 手中接管跟进`
						: subject.ownerId !== null && subject.ownerId !== actor.id
							? `跟进人仍是 ${subject.ownerName}`
							: undefined,
				message: "已登记联系",
				result: undefined,
			};
		});
	},
});

const touchTarget = (id: number) => `联系记录 ${id}`;

export const reviseTouch = defineCommand({
	kind: "revise_touch",
	label: COMMAND_LABEL.revise_touch,
	module: "pool",
	ability: "pool:operate",
	effect: "mutate",
	channels: ["ui", "copilot", "mcp"],
	input: reviseTouchOp,
	guide:
		"revise_touch 修改自己登记过的联系（touchId 取自人员资料里 canEdit 为真的记录、touch）",
	execute: async (tx, actor, op) => {
		const { personId, before, changed } = await targeting(
			touchTarget(op.touchId),
			() => changeTouchIn(tx, actor.id, op.touchId, op.touch),
		);
		const after = op.touch;
		return {
			status: changed ? "applied" : "skipped",
			target: `${await personLabelIn(tx, actor.id, personId)}的联系记录`,
			diff: [
				...change("联系日期", before.touched, after.touched),
				...change("求职意向", before.intent, after.intent),
				...change("下次跟进", before.nextFollowUp, after.nextFollowUp),
				...change("联系备注", before.notes || null, after.notes || null),
			],
			message: changed ? "已修改联系记录" : "联系记录没有变化",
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
	input: deleteTouchOp,
	execute: async (tx, actor, op) => {
		const { personId } = await targeting(touchTarget(op.touchId), () =>
			changeTouchIn(tx, actor.id, op.touchId, null),
		);
		return {
			status: "applied",
			target: `${await personLabelIn(tx, actor.id, personId)}的联系记录`,
			diff: change("联系记录", "1 条", null),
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
	input: (channel) => (channel === "ui" ? setOwnerOp : copilotSetOwnerOp),
	ambiguousDraft: AMBIGUOUS_DRAFT.set_owner,
	guide:
		"set_owner 调整外部候选人的跟进人（mutation: claim 认领 / transfer 转交给 toUserId / release 释放 / assign 批量分配；对方 userId 用 list_assignees 查）",
	execute: async (tx, actor, { mutation }, options) => {
		const target =
			mutation.action === "assign"
				? `${mutation.people.length} 位候选人`
				: await personLabelIn(tx, actor.id, mutation.personId);
		return targeting(target, async () => {
			const moved = await changePersonOwnerIn(
				tx,
				actor.id,
				mutation,
				onProtected(options),
			);
			const { updated, skipped, changedIds, toName } = moved;
			const done = {
				target,
				message: `调整 ${updated} 人${skipped ? `，跳过 ${skipped} 人` : ""}`,
				people: changedIds,
				result: { updated, skipped, changedIds },
			};
			if (mutation.action === "assign") {
				const notes = [
					moved.missing && `${moved.missing} 人找不到或不能分配`,
					moved.unseen && `${moved.unseen} 人对方无权查看，会跳过`,
					moved.held && `${moved.held} 人在他人跟进保护期内，会跳过`,
				].filter(Boolean);
				return {
					status: updated ? "applied" : "skipped",
					...done,
					diff: updated
						? change("跟进人", `${updated} 人`, toName ?? "无")
						: [],
					warning: notes.length
						? notes.join("，")
						: updated
							? undefined
							: "跟进人没有变化",
				};
			}
			const diff = change("跟进人", moved.subject?.ownerName || null, toName);
			if (awaitsConfirm(moved.confirm, options))
				return {
					status: "needs_confirm",
					target,
					diff,
					people: [mutation.personId],
					reason: protectedOwnerWarning(moved.confirm),
				};
			return {
				status: updated ? "applied" : "skipped",
				...done,
				diff,
				warning: updated
					? undefined
					: mutation.action === "claim"
						? "你已是跟进人"
						: "跟进人没有变化",
			};
		});
	},
});

export const deleteSource = defineCommand({
	kind: "delete_source",
	label: COMMAND_LABEL.delete_source,
	module: "pool",
	ability: "pool:operate",
	effect: "destructive",
	channels: ["ui"],
	input: deleteSourceOp,
	auditAs: "talent-remove",
	execute: async (tx, actor, op) => {
		const removed = await targeting("外部资料", () =>
			removeSourceIn(tx, actor.id, op.sourceId),
		);
		return {
			status: "applied",
			target: `${removed.name}的外部资料`,
			diff: change("外部资料", "1 份", null),
			message: "已删除这份资料",
			people: [removed.personId],
			result: undefined,
			afterCommit: async () => {
				await wakeIngestionJob("resume-import");
				if (removed.needsDerive) await wakeIngestionJob("derive");
				await pruneOrphanPhrases();
			},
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
