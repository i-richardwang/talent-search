import { z } from "zod";
import { ENGAGEMENTS, type Engagement, isEngagement } from "#/lib/engagement";
import { MAX_TAG_LEN, MAX_TERM_LEN, tag } from "#/lib/term";
import { standardOf } from "./answer-standard";
import type { ExperienceRow } from "./pipeline";

const MAX_ITEMS = 30;
const LATIN_NAME = /^[a-z][a-z\d.+_/#-]*(?: [a-z\d][a-z\d.+_/#-]*){0,3}$/i;

export type Extraction = {
	items: { text: string; engagement: Engagement | null }[];
};

export type ExtractionResult =
	| { status: "skipped" }
	| { status: "failed" }
	| { status: "done"; value: Extraction };

export const SYSTEM = `你是帮 HR 整理外部工作经历的分析助手。请根据给定的岗位、公司和经历描述，提取可用于按能力检索的技能词，并判断候选人在每项上的投入深度，输出 JSON：{"items": [{"text": "...", "depth": "主导|做过|提到"}]}。

## 能力词提取规则
提取候选人实际使用的技能、工具、方法或业务方向，使用招聘 JD 中“熟悉 ___ / 有 ___ 经验”式的简短名词（通常不超过 8 字）：
- 全面拆分：原文提及的各项能力均需提取；并列技术栈或工具逐项拆开。
- 仅限本人：只提取本人实际承担的工作，不提取公司或团队整体成果。
- 保留业务限定：保留区分业务形态的修饰语（如“跨境支付风控”而非“风控”，“售后客服”而非“客服”）。
- 去除动词包装：“从 0 到 1 搭建数据平台”写“数据平台”，“营销方案制定”写“营销方案”。
- 同义去重：同一能力仅保留最通用的标准词（如写“用户增长”，不再重复“用户和订单增长”）。

## 排除清单（不要提取）
- 目标、指标与业绩结果（如年度销售目标、GMV 目标、投放效率、软件性能）；若原文为“提升转化率”，提取能力“转化率优化”而非“转化率”。
- 日常事务性产出与原始数据（如周报、月报、订单数据、会议纪要）；具备专业门槛的成果可保留（如“销售报表”“授信报告”“策划案”“讲义”）。
- 通用泛化动作与软技能（如需求澄清、方案制定、问题诊断、报告编写、项目推进、沟通、协作、协调）。
- 仅表示场景或行业的名词（如三甲医院、手游、汽车零部件、微信公众号），也不应作为前缀拼接（“汽车零部件采购谈判”写“采购谈判”，“注塑车间来料检验”写“来料检验”）。
- 公司名、产品名、项目名、活动名与内部业务线名；只保留其背后的业务能力（如“某某商城”写“电商运营”）。

## 投入深度（depth）
依据原文直接描述该项的语句三选一；无法明确区分时默认“做过”：
- 主导：承担结果责任（如负责、主导、牵头、从零搭建、带队推进）。
- 做过：亲手执行或参与实施（如开发、实现、使用、执行、维护、参与、协助、配合）。
- 提到：仅声明掌握或列于技术栈（如会、熟悉、了解、掌握），未体现实际应用。
注：总起句“负责某某”仅决定该总项的深度，下文分点工作按各自表述独立定档。

## 严格忠于原文
不补全原文未提及的能力；无可提取项时返回 {"items": []}。

## 示例
输入：
岗位：数据工程师
公司：某电商
描述：负责搭建公司数据仓库，用 Spark、Hive 开发 ETL 任务，每周输出数据质量周报，配合算法团队优化推荐效果，支撑年度 GMV 目标。熟悉 Flink。

输出：
{"items": [{"text": "数据仓库", "depth": "主导"}, {"text": "ETL", "depth": "做过"}, {"text": "Spark", "depth": "做过"}, {"text": "Hive", "depth": "做过"}, {"text": "数据质量", "depth": "做过"}, {"text": "推荐算法优化", "depth": "做过"}, {"text": "Flink", "depth": "提到"}]}`;

const extractionSchema = z.object({
	items: z.array(z.object({ text: z.string(), depth: z.string() })),
});

export const extraction = {
	system: SYSTEM,
	schema: extractionSchema,
	standard: standardOf(SYSTEM, extractionSchema),
	// 仅计入语料解析版本，不计入模型回答缓存键，规则调整时可复用原模型回答。
	wordRules: JSON.stringify([
		MAX_ITEMS,
		MAX_TAG_LEN,
		MAX_TERM_LEN,
		LATIN_NAME.source,
		"deepest-per-term",
	]),
};

export function promptInput(row: {
	title: string;
	company: string;
	description: string;
}): string {
	return `岗位：${row.title}\n公司：${row.company}\n描述：${row.description}`;
}

type SkillSource = Pick<ExperienceRow, "title" | "company" | "description">;

function sourceName(
	word: string,
	{ company, title, description }: SkillSource,
): boolean {
	if (word.length > MAX_TERM_LEN || !LATIN_NAME.test(word)) return false;
	const compact = (s: string) => tag(s).toLowerCase().replaceAll(" ", "");
	const employer = compact(company);
	const spelling = compact(word);
	if (employer && (employer.includes(spelling) || spelling.includes(employer)))
		return false;

	const parts = word.split(/ |(?<=[a-z\d])(?=[A-Z])/u);
	const literal = parts
		.map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
		.join("\\s*");
	const name = new RegExp(`(?<![a-z0-9_+#-])${literal}(?![a-z0-9_+#-])`, "iu");
	return [title, description].some((source) =>
		name.test(source.normalize("NFKC")),
	);
}

function items(value: unknown): unknown[] {
	return Array.isArray(value) ? value : [];
}

function field(value: unknown, name: string): unknown {
	return typeof value === "object" && value !== null
		? (value as Record<string, unknown>)[name]
		: undefined;
}

export function conform(raw: unknown, source: SkillSource): Extraction {
	const short = new Map<string, Extraction["items"][number]>();
	const longNames = new Map<string, Extraction["items"][number]>();
	const { company } = source;
	for (const item of items(field(raw, "items"))) {
		const text = tag(field(item, "text"));
		if (
			!text ||
			(company && (text.includes(company) || company.includes(text)))
		)
			continue;

		const isLong = [...text].length > MAX_TAG_LEN;
		const group = isLong ? longNames : short;
		const seen = group.get(text);
		if (
			!seen &&
			(group.size === MAX_ITEMS || (isLong && !sourceName(text, source)))
		)
			continue;

		const depth = tag(field(item, "depth"));
		const engagement = isEngagement(depth) ? depth : null;
		if (!seen) group.set(text, { text, engagement });
		else if (
			engagement &&
			(!seen.engagement || deeper(engagement, seen.engagement))
		)
			seen.engagement = engagement;
	}
	return {
		items: [...short.values(), ...longNames.values()].slice(0, MAX_ITEMS),
	};
}

function deeper(a: Engagement, b: Engagement): boolean {
	return ENGAGEMENTS.indexOf(a) < ENGAGEMENTS.indexOf(b);
}

export type DeriveInput = Pick<
	ExperienceRow,
	"kind" | "unemployed" | "title" | "company" | "description"
>;

function needsExtraction(row: DeriveInput) {
	return row.kind === "external" && !row.unemployed && Boolean(row.description);
}

export function extractionOf(
	row: DeriveInput,
	payload: unknown,
): ExtractionResult {
	if (!needsExtraction(row)) return { status: "skipped" };
	if (payload == null) return { status: "failed" };
	return { status: "done", value: conform(payload, row) };
}
