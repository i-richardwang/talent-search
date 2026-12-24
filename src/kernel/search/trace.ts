/** schema、检索与前端共用的类型与说法，禁止引入服务端依赖。 */
import type { Mode } from "./query";

export type Matched = { name: string; people: number };

export type PatternCount = {
	/** 任职记录、岗位与技能里命中的写法有几种、涉及多少人。 */
	phrases: number;
	people: number;
	/** 简历原文写到的人数。 */
	descriptionPeople: number;
	/** 部门路径或公司名里带着这几个字的人数。 */
	placePeople: number;
	/** 只列至少两个人写过的任职记录、岗位与技能；原文、部门与公司不列。 */
	top: Matched[];
};

/** 没查成的一条只有原因，没有人数。 */
export type PatternFinding = { pattern: string } & (
	| PatternCount
	| { problem: string }
);

/** 一列里登记过的取值；suppressed 是另有几种写法各只有一个人，不列出来。 */
export type ColumnValues = { values: Matched[]; suppressed: number };

export type NameFinding = {
	query: string;
	people: number;
	/** 只列至少两个人写过的名称；人数照全部算。 */
	values: Matched[];
};

export type StreamFact = {
	stream: string;
	label: string;
	kind: "rating" | "status";
	period: string;
	people: number;
	periods: number;
	first: string | null;
	latest: { start: string; end: string | null } | null;
	values: string[];
	suppressed: number;
};

type IndustryFact = {
	name: string;
	parent: string | null;
	main: number;
	any: number;
};

export type CompanyFacts = {
	industries: IndustryFact[];
	circles: ColumnValues;
	natures: ColumnValues;
	segments: number;
	recognized: number;
	labelled: number;
};

export type Discovery =
	| {
			kind: "overview";
			relations: { name: string; label: string; rows: number }[];
			streams: StreamFact[];
	  }
	| ({ kind: "values"; subject: string } & ColumnValues)
	| { kind: "names"; subject: string; found: NameFinding[] }
	| { kind: "problem"; problem: string };

/** 目录探测的持久化轨迹，省略全库人数以避免与名单人数混淆。 */
export type DiscoveryTrace =
	| { kind: "overview"; streams: { label: string; first: string | null }[] }
	| {
			kind: "values";
			subject: string;
			values: string[];
			/** 还有几种写法各只有一个人，只说有、不列出。 */
			suppressed?: number;
	  }
	| {
			kind: "names";
			subject: string;
			/** matched：有人写到，但没有一种写法够两个人，只说有、不列名称。 */
			found: { query: string; values: string[]; matched?: true }[];
	  }
	| { kind: "problem" };

export type FoundTrace =
	/** 没查成；原因里带着正则，只告诉模型，不进轨迹。 */
	| { problem: true }
	| {
			problem?: undefined;
			phrases: number;
			top: string[];
			descriptionMatched?: boolean;
			placeMatched?: boolean;
	  };

export type Probe = {
	conditions: {
		label: string;
		mode: Mode;
		people: number | null;
	}[];
	total: number | null;
	/** 人或经历太多、列不出名单，total 因此为空。 */
	tooBroad?: true;
	/** 每一条单独都查得动，合起来没查成。 */
	failed?: true;
};

/** wording 故障的 subject 必须为 null，避免将禁用内部术语回显到界面；tooBroad 与 unrunnable 的为 null 时说的是整份条件。 */
export type SubmitIssue = {
	kind: "form" | "wording" | "unrunnable" | "unfound" | "tooBroad";
	subject: string | null;
};

type Stamped = { at: number };

export type TraceStep = Stamped &
	(
		| { tool: "find"; found: FoundTrace[] }
		| { tool: "discover"; discovery: DiscoveryTrace }
		| { tool: "probe"; probe: Probe }
		| { tool: "submit"; issues: SubmitIssue[] }
	);

/** 搜索过程每一步对用户的说法：动作与涉及的关键词，搜索页与AI 助手共用。 */
export function stepTitle(step: TraceStep): {
	action: string;
	keyword: string;
} {
	switch (step.tool) {
		case "find":
			return { action: "查看人才库里的说法", keyword: "" };
		case "discover":
			return discoveryTitle(step.discovery);
		case "probe":
			return {
				action: "试搜",
				keyword: step.probe.conditions.map((c) => c.label).join("、"),
			};
		case "submit":
			return {
				action: "调整搜索条件",
				keyword: [
					...new Set(
						step.issues.flatMap((i) => (i.subject ? [i.subject] : [])),
					),
				].join("、"),
			};
		default:
			return { action: "查看搜索进度", keyword: "" };
	}
}

function discoveryTitle(d: DiscoveryTrace) {
	if (d.kind === "overview") return { action: "查看人才库概况", keyword: "" };
	if (d.kind === "values") return { action: `查看${d.subject}`, keyword: "" };
	if (d.kind === "names")
		return {
			action: `查找${d.subject}`,
			keyword: d.found.map((f) => f.query).join("、"),
		};
	return { action: "查看人才库", keyword: "" };
}
