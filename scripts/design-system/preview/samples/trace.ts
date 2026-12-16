import type { Condition } from "#/capabilities/search/condition";
import type { Probe, TraceStep } from "#/capabilities/search/trace";
import { asQuery, ROUND1_CONDITIONS, ROUND2_CONDITIONS } from "./conditions";

const SEARCHED = [186, 412, 97, 1240];

function tried(list: readonly Condition[], unread: number): Probe {
	return {
		conditions: asQuery(list).map((c, i) => ({
			label: c.label,
			mode: c.mode,
			people: SEARCHED[i] ?? null,
		})),
		total: 0,
		unread,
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
	{ at: T0 + 2400, tool: "probe", probe: tried(ROUND1_CONDITIONS, 212) },
	{ at: T0 + 3100, tool: "read", segments: 160, left: 212 },
	{ at: T0 + 19_000, tool: "judge", fits: 97, unfit: 63 },
	{ at: T0 + 19_600, tool: "read", segments: 52, left: 52 },
	{ at: T0 + 27_000, tool: "judge", fits: 31, unfit: 21 },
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
	{ at: T0 + 63_000, tool: "probe", probe: tried(ROUND2_CONDITIONS, 26) },
	{
		at: T0 + 64_500,
		tool: "submit",
		issues: [{ kind: "unfound", subject: "技术口碑" }],
	},
	{ at: T0 + 65_200, tool: "read", segments: 26, left: 26 },
	{ at: T0 + 71_000, tool: "judge", fits: 15, unfit: 11 },
];

export const ANSWERED_TRACE: TraceStep[] = [
	{
		at: T0 + 80_800,
		tool: "find",
		found: [{ phrases: 2, top: ["技术分享", "内部讲师"] }],
	},
	{ at: T0 + 81_600, tool: "read", segments: 14, left: 14 },
	{ at: T0 + 85_000, tool: "judge", fits: 9, unfit: 5 },
];

export const EDITED_TRACE: TraceStep[] = [
	{ at: T0 + 90_600, tool: "read", segments: 41, left: 41 },
	{ at: T0 + 97_000, tool: "judge", fits: 17, unfit: 24 },
];
