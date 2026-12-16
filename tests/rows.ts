import type { Evidence, PersonDetail } from "#/capabilities/search/result";
import type { Experience } from "#/platform/db/schema";

export const evidence = (over: Partial<Evidence> = {}): Evidence => ({
	experienceId: 1,
	kind: "internal",
	claim: 0,
	route: "role",
	phrase: null,
	engagement: null,
	startDate: "2020-01-01",
	endDate: null,
	company: "",
	department: "云梯物流",
	title: "算法工程师",
	seq: "技术 · 算法",
	...over,
});

export type Segment = Experience &
	Pick<PersonDetail["timeline"][number], "mainIndustries" | "skills">;

export const experience = (over: Partial<Segment> = {}): Segment => ({
	id: 1,
	contentKey: "",
	personId: "T0001",
	kind: "internal",
	experienceType: "work",
	unemployed: false,
	startDate: "2020-01-01",
	endDate: null,
	company: "",
	department: "云梯物流",
	departmentPath: "某事业部/云梯物流",
	companyMeta: null,
	title: "某岗位",
	seqL1: "技术",
	seqL2: "算法",
	seqL3: "",
	seqInferredL1: "",
	seqInferredL2: "",
	level: "M3",
	description: "",
	months: 24,
	extractVersion: null,
	extractPromptHash: null,
	extractContentHash: null,
	extractFailed: false,
	alignVersion: null,
	alignPromptHash: null,
	alignCatalogHash: null,
	alignFailed: false,
	mainIndustries: [],
	skills: [],
	...over,
});
