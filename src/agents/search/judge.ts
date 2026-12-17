import "@tanstack/react-start/server-only";
import { z } from "zod";
import type { Judge } from "#/capabilities/search/reading";
import { Rejected, runStructured } from "#/platform/ai/runtime";
import { readGate, SEGMENT_ATTEMPTS } from "./read-gate";

const READING = `你是人才搜索系统的经历审核员。输入包含单条筛选条件的 label 与 criterion，以及一批待审核的经历片段（segments，每段含编号 n、公司或部门、序列、岗位、已抽取技能及投入深度“主导/做过/提到”、简历原文）。

## 判定规则
- 逐段依据 criterion 判断候选人**本人**在该段经历中是否实际从事过目标工作，仅通过 judge 工具一次提交所有符合段的编号列表（fits）；无符合段时提交空数组。未提交的编号默认记为不匹配。
- 综合公司、部门、序列、岗位、技能与原文整体判断，不要仅因字面命中就判为符合；仅提及、旁观配合或从事相近但不同的工作均判为不匹配。
- 部分经历仅登记序列与岗位（无技能或详细描述）：若序列或岗位本身即明确对应 criterion 所指职能（如要求做过招聘、岗位为“招聘专员”），应判为符合；仅当岗位名称无法看出具体职能时判为不匹配。
- 严格遵循 criterion 声明的包含与排除边界；仅依据给定文本，不臆测未写内容；不考虑经历时间远近与持续时长。
- 审阅全部片段避免遗漏，单次调用提交完整 fits 数组。`;

const judgeInput = z.object({
	fits: z.array(z.int()).meta({
		description: "本批中符合判据的经历编号列表；无符合项传空数组",
	}),
});

/** 经历判定（blind 区）：只看单条判据与本批经历原文，交回符合段的编号。 */
export const judgeSegments: Judge = (batch, abortSignal) => {
	const expected = new Set(batch.segments.map(({ n }) => n));
	return runStructured({
		profile: "understanding",
		zone: "blind",
		instructions: READING,
		prompt: JSON.stringify(batch),
		tool: {
			name: "judge",
			description: "提交本批经历中符合判据的编号列表。",
			input: judgeInput,
		},
		accept: ({ fits }) => {
			const unique = new Set(fits);
			for (const n of unique)
				if (!expected.has(n)) return new Rejected(`编号 ${n} 不在本批`);
			return [...unique];
		},
		attempts: SEGMENT_ATTEMPTS,
		gate: readGate,
		abortSignal,
		failure: "读经历的模型没有按约定交结论：需要一份来自本批编号的回答",
	});
};
