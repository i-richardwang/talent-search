import { z } from "zod";

export const TOUCH_INTENTS = [
	"积极看机会",
	"开放可聊",
	"暂不看机会",
	"流程中",
	"暂不联系",
] as const;

export type TouchIntent = (typeof TOUCH_INTENTS)[number];

const fields = z
	.object({
		touched: z.iso.date().nullable().default(null),
		intent: z.enum(TOUCH_INTENTS).nullish(),
		nextFollowUp: z.iso.date().nullish(),
		notes: z.string().trim().max(2000).default(""),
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

export type TouchEntry = {
	id: number;
	author: string;
	created: string;
	canEdit: boolean;
	touch: Touch;
};
