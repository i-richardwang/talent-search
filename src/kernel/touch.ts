import { z } from "zod";

export const TOUCH_INTENTS = [
	"积极看机会",
	"开放可聊",
	"暂不看机会",
	"流程中",
	"暂不联系",
] as const;

export type TouchIntent = (typeof TOUCH_INTENTS)[number];

export const TOUCH_NOTES_MAX = 2000;

const note = z
	.string()
	.trim()
	.max(TOUCH_NOTES_MAX, `联系备注不能超过 ${TOUCH_NOTES_MAX} 字`);
const details = z.strictObject({
	touched: z.iso.date().nullable(),
	intent: z.enum(TOUCH_INTENTS).nullish(),
	nextFollowUp: z.iso.date().nullish(),
	notes: note,
});

const fields = z
	.object({
		...details.shape,
		touched: details.shape.touched.default(null),
		notes: note.default(""),
	})
	.refine(
		(t) => !t.touched || !t.nextFollowUp || t.nextFollowUp >= t.touched,
		"下次跟进日期不能早于联系日期",
	);

export type Touch = z.infer<typeof fields>;

function hasContent(touch: Touch) {
	return Boolean(
		touch.touched || touch.intent || touch.nextFollowUp || touch.notes,
	);
}

export const touchSchema = fields.refine(hasContent, "请至少填写一项联系信息");
export const optionalTouchSchema = fields.transform((touch) =>
	hasContent(touch) ? touch : null,
);

// 修改时缺席的值保留原样。日期先后和内容非空须在合并后判断。
const changes = details.partial().extend({
	appendNotes: note.min(1).optional(),
});
export type TouchChange = z.infer<typeof changes>;
const hasChanges = (value: TouchChange) =>
	Object.values(value).some((field) => field !== undefined);
export const touchChangeSchema = changes
	.refine(hasChanges, "请填写要修改的内容")
	.refine(
		(t) => t.notes === undefined || t.appendNotes === undefined,
		"不能同时替换和追加联系备注",
	);
export const copilotTouchChange = changes
	.omit({ notes: true })
	.refine(hasChanges, "请填写要修改的内容");

export function changedTouchFields(before: Touch, after: Touch): TouchChange {
	return {
		...(before.touched !== after.touched && { touched: after.touched }),
		...(before.intent !== after.intent && { intent: after.intent }),
		...(before.nextFollowUp !== after.nextFollowUp && {
			nextFollowUp: after.nextFollowUp,
		}),
		...(before.notes !== after.notes && { notes: after.notes }),
	};
}

export type TouchEntry = {
	id: number;
	author: string;
	created: string;
	canEdit: boolean;
	touch: Touch;
};
