import "@tanstack/react-start/server-only";
import { z } from "zod";
import type { SegmentBatch } from "#/capabilities/search/segment-batches";
import { MAX_MATCH_SCORE } from "#/capabilities/search/weights";
import { Rejected, runStructured } from "#/platform/ai/runtime";
import { readGate, SEGMENT_ATTEMPTS } from "./read-gate";

const SCORING = `每段经历均已按 criterion 确认为符合。请为每段给出 1–100 的整数匹配分，衡量本人实际承担的工作与该要求的贴合程度。

## 评分维度与锚点
依据工作对象、本人负责任务、所处环节与职责范围综合定分（可使用区间内任意整数）：
- 低分区：仅涉及目标工作中非常有限或边缘的一步；
- 中分区：直接承担目标工作中具有实质作用的部分职责；
- 高分区：本人职责与目标工作大部分重合；
- 接近满分：职责、对象与范围高度吻合。

示例：要求“建设数据仓库”时，仅维护既有入仓任务约 24 分，负责交易主题分层建模与入仓约 73 分，直接负责新仓从建模到上线约 96 分；若要求改为“维护入仓任务”，第一段亦可给高分。

## 评分约束
- 仅依据已有文本可支持的职责判断；岗位名称本身已清晰表明承担目标工作的也可给高分。
- 描述长短、关键词堆砌、公司名气、职级、年限及是否列举量化业绩均不单独加分。
- 逐段按统一绝对尺度打分，职责证据等价可同分，不按批次内相对排名拉分。调用 score 覆盖全部编号 n。`;

const scoreInput = z.strictObject({
	scores: z.array(
		z.strictObject({
			n: z.int(),
			score: z.int().min(1).max(MAX_MATCH_SCORE),
		}),
	),
});

/** 匹配评分（blind 区）：为已确认符合的每段经历给 1–100 的整数分，须恰好覆盖本批编号。 */
export function scoreSegments(batch: SegmentBatch, abortSignal?: AbortSignal) {
	const expected = new Set(batch.segments.map(({ n }) => n));
	return runStructured({
		profile: "understanding",
		zone: "blind",
		instructions: SCORING,
		prompt: JSON.stringify(batch),
		tool: {
			name: "score",
			description: "提交已符合的每段经历的匹配分。",
			input: scoreInput,
		},
		accept: ({ scores }) => {
			const byN = new Map(scores.map(({ n, score }) => [n, score]));
			if (byN.size !== expected.size || byN.size !== scores.length)
				return new Rejected("每个编号恰好评一次");
			for (const n of expected)
				if (!byN.has(n)) return new Rejected(`缺少编号 ${n}`);
			return byN;
		},
		attempts: SEGMENT_ATTEMPTS,
		gate: readGate,
		abortSignal,
		failure: "匹配评分未完整覆盖已确认的经历",
	});
}
