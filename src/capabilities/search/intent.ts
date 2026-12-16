import { z } from "zod";
import type { VocabKey } from "#/kernel/dimensions";
import { boundedText } from "#/kernel/text";
import { MODES } from "./condition";
import {
	contentKey,
	type DraftCondition,
	draftsOf,
	newConditionId,
	type Query,
	type QueryCondition,
	withOff,
} from "./query";
import type { Matched } from "./trace";

export type Vocabulary = { [K in VocabKey]: readonly Matched[] };

const conditionItem = z.object({
	id: z.string().optional().meta({
		description: "沿用或修改现有条件时原样保留其 id；新增条件省略此字段",
	}),
	label: z.string().meta({
		description: "面向 HR 展示的简洁条件摘要（不含内部术语或括号）",
	}),
	mode: z.enum(MODES).meta({
		description:
			"must=必须满足；boost=加分偏好；exclude=排除（不能拥有任何此类经历，仅用于 experience）",
	}),
	from: z.enum(["experience", "person"]).meta({
		description:
			"experience=单段工作经历 e（带 seek 时可引用命中 h）；person=人员档案 p",
	}),
	seek: z
		.object({
			criterion: z.string().meta({
				description:
					"2–3 句自包含的判定标准，明确符合与不符合边界，供后续逐段审查经历使用",
			}),
			patterns: z.array(z.string()).meta({
				description:
					"不区分大小写的召回正则列表（任一命中即召回候选段）；无法按字面召回时传空数组，此时 where 命中的全部经历均进入审查",
			}),
		})
		.optional()
		.meta({ description: "仅用于 experience：界定目标工作内容与经历职责" }),
	where: z.string().meta({
		description: "合法 SQL 布尔表达式；无额外限定时填 true",
	}),
	params: z
		.record(z.string(), z.union([z.string(), z.number()]))
		.optional()
		.meta({ description: "where 中 :name 占位符对应的绑定参数" }),
	minMonths: z.int().optional().meta({
		description: "仅用于 experience 的 must/boost：合格经历累计至少满多少个月",
	}),
});

/** 条数与长度上限在 query.ts 校验，不在此处截断。 */
export const submissionSchema = z.object({
	conditions: z.array(conditionItem).meta({
		description:
			"完整的目标条件列表。单条条件内约束同一段经历（同一个 e），不同条件之间约束同一人",
	}),
	note: z
		.object({
			says: z.string().meta({
				description: "面向 HR 的单句说明或澄清问题（不含人数与括号）",
			}),
			current: z.string().nullable().meta({
				description:
					"存在 options 时必填：用 HR 口径说明当前条件采用的默认解释；无 options 时填 null",
			}),
			options: z
				.array(
					z.object({
						label: z.string().meta({
							description:
								"供 HR 点击切换的完整指令句（点击后将作为下一轮输入）",
						}),
						detail: z
							.string()
							.meta({ description: "简述选择该项后的筛选变化，不含人数" }),
					}),
				)
				.meta({ description: "可供 HR 切换的备选口径；无选项时传空数组" }),
		})
		.nullable()
		.meta({
			description:
				"仅用于提示无法表达的需求或需要 HR 裁决的语义歧义；不复述条件、不报告人数或零结果；无需说明时填 null",
		}),
});

export type Submission = z.infer<typeof submissionSchema>;

type Choice = { label: string; detail?: string };

export type TurnNotes = {
	says: string;
	choices: { current: string; others: Choice[] } | null;
};

const OTHERS_MAX = 3;

export type Understood = { query: Query; notes: TurnNotes | null };

function resolveIds(
	drafts: readonly DraftCondition[],
	known: readonly QueryCondition[],
): QueryCondition[] {
	const byId = new Map(known.map((c) => [c.id, c]));
	const byContent = new Map<string, QueryCondition>();
	for (const c of known)
		if (!byContent.has(contentKey(c))) byContent.set(contentKey(c), c);
	const used = new Set<string>();
	return drafts.map((d) => {
		let id = d.id && byId.has(d.id) && !used.has(d.id) ? d.id : undefined;
		if (!id) {
			const same = byContent.get(contentKey(d));
			if (same && !used.has(same.id)) id = same.id;
		}
		id ??= newConditionId();
		used.add(id);
		return { ...d, id };
	});
}

export function understood(
	raw: unknown,
	base: readonly QueryCondition[],
): Understood {
	const value = (raw ?? {}) as Record<string, unknown>;
	const prior = new Map(base.map((c) => [c.id, c]));
	const conditions = resolveIds(
		draftsOf(value.conditions).map((d) => withOff(d, null)),
		base,
	).map((c) => {
		const before = prior.get(c.id);
		return before?.off && contentKey(before) === contentKey(c)
			? withOff(c, before.off)
			: c;
	});
	return { query: { conditions }, notes: notesOf(value.note) };
}

/** 缺少 current 时丢弃整组选项，避免用户无法判断当前生效口径。 */
function notesOf(raw: unknown): TurnNotes | null {
	const note = (raw ?? {}) as Record<string, unknown>;
	const says = boundedText(note.says);
	if (!says) return null;
	const current = boundedText(note.current);
	const seen = new Set(current ? [current] : []);
	const others: Choice[] = [];
	for (const item of Array.isArray(note.options) ? note.options : []) {
		const entry = (item ?? {}) as Record<string, unknown>;
		const label = boundedText(entry.label);
		if (!label || seen.has(label)) continue;
		seen.add(label);
		const detail = boundedText(entry.detail);
		others.push({ label, ...(detail && { detail }) });
		if (others.length === OTHERS_MAX) break;
	}
	return {
		says,
		choices: current && others.length > 0 ? { current, others } : null,
	};
}

export function unanswered(raw: unknown, result: Understood): string | null {
	const value = (raw ?? {}) as Record<string, unknown>;
	const asked = Array.isArray(value.conditions) ? value.conditions.length : 0;
	if (result.query.conditions.length > 0) return null;
	if (asked > 0)
		return `查询理解给出的条件全部不合规，校验后一个不剩：${JSON.stringify(
			value.conditions,
		).slice(0, 400)}`;
	if (!result.notes) return "查询理解既没有给出条件，也没有说明为什么";
	return null;
}
