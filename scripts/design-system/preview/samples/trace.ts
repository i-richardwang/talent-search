import type { Condition } from "#/kernel/search/condition";
import type { Probe, TraceStep } from "#/kernel/search/trace";
import { asQuery, ROUND1_CONDITIONS, ROUND2_CONDITIONS } from "./conditions";

const SEARCHED = [186, 412, 97, 1240];

function tried(list: readonly Condition[]): Probe {
	return {
		conditions: asQuery(list).map((c, i) => ({
			label: c.label,
			mode: c.mode,
			people: SEARCHED[i] ?? null,
		})),
		total: 0,
	};
}

export const T0 = Date.UTC(2026, 8, 26, 2, 0, 0);

export const ROUND1_TRACE: TraceStep[] = [
	{
		at: T0,
		tool: "discover",
		discovery: {
			kind: "overview",
			streams: [{ label: "绩效", first: "2023-07-01" }],
		},
	},
	{
		at: T0 + 800,
		tool: "find",
		found: [
			{
				phrases: 23,
				top: [
					"推荐系统",
					"搜索推荐",
					"推荐算法",
					"推荐策略",
					"推荐引擎",
					"个性化推荐",
					"内容推荐",
					"推荐排序",
				],
			},
		],
	},
	{ at: T0 + 2400, tool: "probe", probe: tried(ROUND1_CONDITIONS) },
];

export const ROUND2_TRACE: TraceStep[] = [
	{
		at: T0 + 60_000,
		tool: "find",
		found: [
			{ phrases: 2, top: ["团队管理", "带团队"] },
			{ phrases: 0, top: [] },
		],
	},
	{
		at: T0 + 61_500,
		tool: "discover",
		discovery: {
			kind: "values",
			subject: "学历",
			values: ["本科", "硕士", "博士"],
		},
	},
	{ at: T0 + 63_000, tool: "probe", probe: tried(ROUND2_CONDITIONS) },
	{
		at: T0 + 64_500,
		tool: "submit",
		issues: [{ kind: "unfound", subject: "技术口碑" }],
	},
];

export const ANSWERED_TRACE: TraceStep[] = [
	{
		at: T0 + 80_800,
		tool: "find",
		found: [{ phrases: 2, top: ["技术分享", "内部讲师"] }],
	},
];
