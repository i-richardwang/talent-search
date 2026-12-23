import type { ConditionExplained } from "#/kernel/search/explain";
import type { QueryCondition } from "#/kernel/search/query";

type Sample = {
	title: string;
	description: string;
	condition: QueryCondition;
	explained: ConditionExplained;
};

export const EXPLAIN_SAMPLES: Sample[] = [
	{
		title: "工作内容加几种经历",
		description:
			"名称说的是一件事，点开看它实际要什么：工作内容一句一行，算的打勾、不算的打叉；经历范围一种一张卡，卡头是经历的来源，卡与卡之间是「或」。同一属性的几个取值合成一行。",
		condition: {
			from: "experience",
			id: "sample-ops",
			predicate: {
				kind: "or",
				items: [
					{
						kind: "and",
						items: [
							{ kind: "compare", col: "kind", op: "=", value: "external" },
							{
								kind: "array",
								col: "main_industries",
								op: "overlap",
								values: ["到店与本地生活", "外卖"],
							},
						],
					},
					{
						kind: "and",
						items: [
							{ kind: "compare", col: "kind", op: "=", value: "internal" },
							{
								kind: "or",
								items: [
									{
										kind: "like",
										col: "department_path",
										pattern: "%本地生活%",
										caseInsensitive: true,
									},
									{
										kind: "like",
										col: "department_path",
										pattern: "%外卖%",
										caseInsensitive: true,
									},
								],
							},
						],
					},
				],
			},
			label: "在主营本地生活或外卖的公司做运营",
			mode: "must",
			seek: {
				patterns: ["运营"],
				criterion:
					"本人做运营：商家运营、用户运营、活动运营这些运营岗位都算。销售、客服、产品经理不算；只做配送调度的也不算运营。",
			},
		},
		explained: {
			work: {
				criterion:
					"本人做运营：商家运营、用户运营、活动运营这些运营岗位都算。销售、客服、产品经理不算；只做配送调度的也不算运营。",
			},
			months: null,
			options: [
				{
					lead: "外部经历",
					rows: [
						{
							field: "外部行业",
							kind: "fact",
							value: [
								{ tag: "到店与本地生活" },
								{ word: "/" },
								{ tag: "外卖" },
							],
						},
					],
				},
				{
					lead: "公司内经历",
					rows: [
						{
							field: "部门路径",
							kind: "fact",
							value: [
								{ word: "含" },
								{ tag: "本地生活" },
								{ word: "/" },
								{ tag: "外卖" },
							],
						},
					],
				},
			],
		},
	},
	{
		title: "背景条件",
		description:
			"没写做过什么的条件只有经历范围：一张卡里几行都要满足；设了累计时长的另起一节。",
		condition: {
			from: "experience",
			id: "sample-big",
			predicate: {
				kind: "and",
				items: [
					{ kind: "compare", col: "kind", op: "=", value: "external" },
					{
						kind: "compare",
						col: "company_tag",
						op: "=",
						value: "头部大厂",
					},
					{
						kind: "like",
						col: "title",
						pattern: "%实习%",
						caseInsensitive: true,
						negated: true,
						includeNull: true,
					},
				],
			},
			label: "在头部大厂待过 3 年以上",
			mode: "boost",
			minMonths: 36,
		},
		explained: {
			work: null,
			months: 36,
			options: [
				{
					lead: "外部经历",
					rows: [
						{ field: "外部公司", kind: "fact", value: [{ tag: "头部大厂" }] },
						{
							field: "岗位",
							kind: "fact",
							value: [
								{ word: "不含" },
								{ tag: "实习" },
								{ word: "（含未填写）" },
							],
						},
					],
				},
			],
		},
	},
	{
		title: "人的条件",
		description:
			"说的是这个人，节名是人员要求。按期的记录（绩效、高潜）在卡里再列一节：几期、每期要怎样。",
		condition: {
			from: "person",
			id: "sample-perf",
			predicate: {
				kind: "count",
				relation: "rating",
				stream: "perf",
				where: {
					kind: "and",
					items: [
						{
							kind: "compare",
							col: "period_end",
							op: ">=",
							value: { today: -3, unit: "year" },
						},
						{ kind: "scale", col: "value_rank", op: ">=", value: "A" },
					],
				},
				op: ">=",
				value: 2,
			},
			label: "近三年绩效 A 及以上至少两次",
			mode: "must",
		},
		explained: {
			work: null,
			months: null,
			options: [
				{
					lead: null,
					rows: [
						{
							head: "至少 2 期绩效这样",
							kind: "nested",
							options: [
								{
									lead: null,
									rows: [
										{
											field: "期末",
											kind: "fact",
											value: [{ word: "不早于" }, { word: "3 年前" }],
										},
										{
											field: "档",
											kind: "fact",
											value: [{ tag: "A" }, { word: "及以上" }],
										},
									],
								},
							],
						},
					],
				},
			],
		},
	},
	{
		title: "排除",
		description:
			"排除的条件先说一句「有下面这样一段经历的人不要」；关键词条件没写判断标准，工作内容说经历里写到什么，并写明只看任职记录、岗位与技能。",
		condition: {
			from: "experience",
			id: "sample-sales",
			predicate: { kind: "true" },
			label: "做过销售",
			mode: "exclude",
			seek: { patterns: ["销售", "BD"] },
		},
		explained: {
			months: null,
			options: [
				{
					lead: null,
					rows: [
						{
							kind: "fact",
							field: "命中来源",
							value: [
								{ tag: "任职记录" },
								{ word: "/" },
								{ tag: "岗位" },
								{ word: "/" },
								{ tag: "技能" },
							],
						},
					],
				},
			],
			work: { written: [{ tag: "销售" }, { word: "/" }, { tag: "BD" }] },
		},
	},
];
