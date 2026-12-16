import { z } from "zod";
import { standardOf } from "./answer-standard";
import type { DeriveInput } from "./extract";

const SCHEMA = z.object({ seq: z.string() });

/** [一级序列, 二级序列] */
export type SeqPair = [string, string];

// 二级序列在前，便于自回归生成先按岗位名确定二级序列，再约束所属一级。
function line([l1, l2]: SeqPair): string {
	return `${l2}（${l1}）`;
}

export function systemPrompt(tree: SeqPair[]): string {
	const listing = tree.map((pair) => `- ${line(pair)}`).join("\n");
	return `请根据给定外部工作经历的岗位名称与职责描述，判断其在本公司属于哪个序列。可选序列清单如下（格式为“二级序列（一级序列）”）：

${listing}

输出 JSON：{"seq": "清单中的精确一项或空字符串"}

判定规则：
- 必须从上述清单中原样选取一项（不含前缀“- ”）。
- 以岗位名称和实际职责为判断依据；公司名仅辅助理解行业，不可单凭公司名归类。
- 若无职责描述但岗位名语义明确（如产品经理、客服、数据分析师、Java 开发），应直接依据岗位名归类，不要因缺少描述而放弃。
- 同一一级序列下存在多个二级序列时，优先选择与岗位名称最贴近的项或该类岗位的通用二级名称。
- 仅当岗位名过于宽泛无法识别职能（如经理、专员、管培生、合伙人），或清单中无匹配序列时，返回 {"seq": ""}，切勿强行归类。`;
}

/** 返回匹配到的序列对或 ["", ""]（合法无匹配）；无效回答返回 null。 */
export function conform(raw: unknown, tree: SeqPair[]): SeqPair | null {
	const parsed = SCHEMA.safeParse(raw);
	if (!parsed.success) return null;
	const picked = parsed.data.seq.trim();
	if (!picked) return ["", ""];
	return tree.find((pair) => line(pair) === picked) ?? null;
}

export function alignment(tree: SeqPair[]) {
	const system = systemPrompt(tree);
	const schema = z.object({ seq: z.enum(["", ...tree.map(line)]) });
	return { system, schema, standard: standardOf(system, schema) };
}

export function alignmentOf(
	row: DeriveInput,
	tree: SeqPair[],
	payload: unknown,
): SeqPair | null {
	if (!tree.length || row.kind !== "external" || row.unemployed)
		return ["", ""];
	return conform(payload, tree);
}
