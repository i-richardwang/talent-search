import { z } from "zod";

export const TOUCH_INTENTS = [
	"积极看机会",
	"开放可聊",
	"暂不看机会",
	"推进中",
	"暂不联系",
] as const;

const fields = z.object({
	touched: z.iso.date().nullable().default(null),
	intent: z.enum(TOUCH_INTENTS).nullish(),
	nextFollowUp: z.iso.date().nullish(),
	notes: z.string().trim().max(2000).default(""),
});
export type Touch = z.infer<typeof fields>;
export function hasTouch(value: Touch) {
	return Boolean(
		value.touched || value.intent || value.nextFollowUp || value.notes.trim(),
	);
}
export const touchSchema = fields
	.refine(hasTouch, "请至少填写一项联系信息")
	.refine(
		(t) => !t.touched || !t.nextFollowUp || t.nextFollowUp >= t.touched,
		"下次跟进日期不能早于联系日期",
	);
