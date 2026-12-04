/** schema、检索与前端共用类型，禁止引入服务端依赖。 */
import type { Mode } from "./condition";

export type Matched = { name: string; people: number };

export type PatternFinding = {
	pattern: string;
	phrases: number;
	people: number;
	descriptionPeople: number | null;
	top: Matched[];
	problem: string | null;
};

export type NameFinding = {
	query: string;
	people: number;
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
};

type IndustryFact = {
	name: string;
	parent: string | null;
	main: number;
	any: number;
};

export type CompanyFacts = {
	industries: IndustryFact[];
	circles: Matched[];
	natures: Matched[];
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
	| { kind: "values"; subject: string; values: Matched[] }
	| { kind: "names"; subject: string; found: NameFinding[] }
	| { kind: "problem"; problem: string };

/** 目录探测的持久化轨迹，省略全库人数以避免与名单人数混淆。 */
export type DiscoveryTrace =
	| { kind: "overview"; streams: { label: string; first: string | null }[] }
	| { kind: "values"; subject: string; values: string[] }
	| {
			kind: "names";
			subject: string;
			found: { query: string; values: string[] }[];
	  }
	| { kind: "problem" };

export type FoundTrace = {
	phrases: number;
	top: string[];
	descriptionMatched?: boolean;
};

export type Probe = {
	conditions: {
		label: string;
		mode: Mode;
		people: number | null;
	}[];
	total: number | null;
	unread: number;
};

/** wording 故障的 subject 必须为 null，避免将禁用内部术语回显到界面。 */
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
		/** left 包含本批 segments 在内。 */
		| { tool: "read"; segments: number; left: number }
		| { tool: "read"; unlisted: true }
		| { tool: "judge"; fits: number; unfit: number }
		| { tool: "score"; segments: number }
		| { tool: "score"; unavailable: true }
		| { tool: "submit"; issues: SubmitIssue[] }
	);
