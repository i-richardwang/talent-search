import { DIM_KEYS, type DimKey, type Facet } from "#/kernel/dimensions";
import type { Engagement } from "#/kernel/engagement";
import type { ExperienceRecord, Route } from "#/kernel/experience";
import type { PersonCard } from "#/kernel/person";
import type { KeywordField } from "#/kernel/search/keywords";
import type { Claim } from "#/kernel/search/query";
import type {
	PersonVerification,
	Reading,
	Verdict,
} from "#/kernel/search/verification";
import type { EmptyReason, UnlistedReason } from "./empty";

export type Evidence = {
	conditionId: string;
	verdict: Verdict | null;
	matchScore: number | null;
	quote: string | null;
	reason: string | null;
	experienceId: number;
	kind: ExperienceRecord["kind"];
	claim: number;
	route: Route;
	phrase: string | null;
	engagement: Engagement | null;
	startDate: string;
	endDate: string | null;
	company: string;
	department: string;
	departmentPath: string;
	title: string;
	seq: string;
};

export function placeOf(segment: { company: string; department: string }) {
	return segment.company || segment.department;
}

export type ResultPerson = Pick<
	PersonCard,
	| "personId"
	| "name"
	| "curDept"
	| "curTitle"
	| "curLevel"
	| "empId"
	| "talentType"
	| "touchIntent"
	| "lastTouchedAt"
	| "nextFollowUpAt"
	| "recentCompany"
	| "recentTitle"
	| "ownerId"
	| "ownerName"
> & {
	ownerProtected: boolean;
};

export type EducationEntry = {
	school: string;
	major: string;
	educationLevel: string;
	schoolTier: string;
	overseasEducated: boolean | null;
	startDate: string | null;
	endDate: string | null;
	graduationYear: number | null;
};

export type InterviewRoundEntry = {
	id: number;
	roundNo: number;
	roundName: string;
	interviewedAt: string | null;
	result: string;
	roundScore: string;
	dimensionScores: Record<string, string | number> | null;
	comment: string;
	strengths: string;
	weaknesses: string;
	risks: string;
};

export type InterviewEntry = {
	id: number;
	recruitment: string;
	jobTitle: string;
	jobSeqL1: string;
	jobSeqL2: string;
	targetLevel: string;
	appliedAt: string | null;
	endedAt: string | null;
	outcome: string;
	outcomeReason: string;
	overallScore: string;
	evaluationMissing: boolean;
	rounds: InterviewRoundEntry[];
};

export type PersonOwnerSummary = {
	id: string | null;
	name: string;
	activeProtection: boolean;
	canClaim: boolean;
	canTransfer: boolean;
	canRelease: boolean;
};

export type PersonDetail = {
	person: Pick<
		PersonCard,
		| "personId"
		| "name"
		| "curDept"
		| "curTitle"
		| "curSeqL1"
		| "curSeqL2"
		| "curSeqL3"
		| "curLevel"
		| "hireDate"
		| "recruitment"
		| "empId"
		| "talentType"
		| "touchIntent"
		| "lastTouchedAt"
		| "recentCompany"
		| "recentTitle"
		| "nextFollowUpAt"
	>;
	owner: PersonOwnerSummary;
	educations: EducationEntry[];
	interviews: InterviewEntry[];
	timeline: (Pick<
		ExperienceRecord,
		| "id"
		| "kind"
		| "experienceType"
		| "startDate"
		| "endDate"
		| "company"
		| "department"
		| "departmentPath"
		| "companyMeta"
		| "title"
		| "seqL1"
		| "seqL2"
		| "seqL3"
		| "seqInferredL1"
		| "seqInferredL2"
		| "level"
		| "description"
		| "months"
	> & {
		/** 仅最细粒度一级主营行业（区别于 DimSource 中展开上级后的列表）。 */
		mainIndustries: string[];
		skills: { text: string; engagement: Engagement | null }[];
	})[];
};

type PopulationResult = {
	person: ResultPerson;
};

export type RankedResult = PopulationResult & {
	verification: PersonVerification;
	depth: number;
	basis: (ClaimBasis | null)[];
	evidence: Evidence[];
};

export type SearchResult = PopulationResult | RankedResult;

export type ClaimBasis = {
	segments: number;
	months: number;
	endDate: string | null;
};

export type Facets = { [K in DimKey]: Facet<K>[] };

type Listed = {
	/** 只数名单上的人；没看全的与不符的都不计入。 */
	facets: Facets;
	total: number;
	empty: EmptyReason | null;
};

/** 列出了名单：人数、分面与名单都是查出来的，0 就是一个也没有。 */
export type Listing =
	| (Listed &
			Reading & {
				order: "evidence";
				verifiable: boolean;
				claims: Claim[];
				results: RankedResult[];
			})
	| (Listed & {
			order: "person";
			claims: [];
			results: PopulationResult[];
	  });

/** 列不出名单：没有执行或人太多，没有人数可说，也就不带人数和空名单，免得被当成没有人。 */
type Unlisted = { order: "unlisted"; reason: UnlistedReason };

export type SearchOutcome = Listing | Unlisted;

/** 列出来的名单；还没有结果，或列不出时为 null。 */
export function listingOf(outcome: SearchOutcome | null): Listing | null {
	return outcome?.order === "unlisted" ? null : outcome;
}

export function emptyFacets(): Facets {
	const facets = {} as Facets;
	for (const key of DIM_KEYS) facets[key] = [];
	return facets;
}

/** 一条联想：加进哪一类条件、加什么；只有行业按整个名字找，人数对得上，其余按包含找，不写人数。 */
export type Suggestion = {
	field: KeywordField;
	value: string;
	people: number | null;
};
