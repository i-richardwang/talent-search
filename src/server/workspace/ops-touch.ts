import "@tanstack/react-start/server-only";
import { TOUCH_INTENTS } from "#/ingestion/touch";
import { ownerActions } from "#/lib/candidates";
import { DENIED_REASON } from "../access";
import { addTouch, changeTouch } from "../person-touches";
import {
	blocked,
	change,
	demand,
	type OpHandler,
	personLabel,
	protectedOwnerWarning,
} from "./ops-types";

export const recordTouchHandler: OpHandler<"record_touch"> = {
	ability: "pool:operate",
	guide: (mode) =>
		mode === "mcp"
			? `record_touch 登记一次联系（personId、touch{touched,intent,nextFollowUp,notes}；intent 只能是 ${TOUCH_INTENTS.join("、")} 或 null；接管跟进时加 takeover: direct|confirm）`
			: `record_touch 登记一次联系（personId、touch{touched,intent,nextFollowUp,notes}；intent 只能是 ${TOUCH_INTENTS.join("、")} 或 null；对方已有别的跟进人且用户明确要接手时加 takeover: "direct"）`,
	refs: (op) => ({ people: [op.personId] }),
	preview: (actor, facts, op) => {
		const operate = actor.abilities["pool:operate"];
		const p = facts.people.get(op.personId);
		const target = p ? personLabel(p) : op.personId;
		if (!operate) return blocked(target, DENIED_REASON["pool:operate"]);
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
		const { claim } = ownerActions(
			{
				external: true,
				ownerId: p.ownerId,
				ownerProtected: p.ownerProtected,
			},
			{ id: actor.id, admin: actor.admin, operate },
		);
		if (claim === "confirm" && op.takeover !== "confirm")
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
	apply: async (actor, op) => {
		demand(actor, "pool:operate");
		await addTouch(actor.id, op.personId, op.touch, op.takeover);
		return {
			status: "applied",
			message: "已登记联系",
			people: [op.personId],
		};
	},
};

export const reviseTouchHandler: OpHandler<"revise_touch"> = {
	ability: "pool:operate",
	guide:
		"revise_touch 修改自己登记过的联系（touchId 取自人员资料里 canEdit 为真的记录、touch）",
	refs: (op) => ({ touches: [op.touchId] }),
	preview: (actor, facts, op) => {
		const found = facts.touches.get(op.touchId);
		const p = found ? facts.people.get(found.personId) : undefined;
		const target = p ? `${personLabel(p)}的联系记录` : `联系记录 ${op.touchId}`;
		if (!actor.abilities["pool:operate"])
			return blocked(target, DENIED_REASON["pool:operate"]);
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
	apply: async (actor, op) => {
		demand(actor, "pool:operate");
		const personId = await changeTouch(actor.id, op.touchId, op.touch);
		return {
			status: "applied",
			message: "已修改联系记录",
			people: [personId],
		};
	},
};
