import { compileConditions } from "#/capabilities/search/compile";
import type { Condition } from "#/capabilities/search/condition";
import type { EmptyReason, Incomplete } from "#/capabilities/search/empty";
import { conditionsOfKeywords } from "#/capabilities/search/keywords";
import {
	type Claim,
	type QueryCondition,
	rolesOf,
} from "#/capabilities/search/query";
import type { SearchSpec } from "#/capabilities/search/spec";

export const RECOMMEND: Condition = {
	about: "experience",
	mode: "must",
	what: ["推荐系统", "推荐算法"],
};

const BIG_COMPANY: Condition = {
	about: "experience",
	mode: "boost",
	companyTag: ["大厂"],
	minMonths: 36,
};

const TEAM: Condition = {
	about: "experience",
	mode: "boost",
	what: ["团队管理"],
};

const MASTER: Condition = {
	about: "person",
	mode: "must",
	field: "education",
	atLeast: "硕士",
};

export const EXCLUDE_INTERN: Condition = {
	about: "experience",
	mode: "exclude",
	what: ["实习"],
};

export const ROUND1_CONDITIONS: Condition[] = [RECOMMEND, BIG_COMPANY];

export const ROUND2_CONDITIONS: Condition[] = [
	RECOMMEND,
	BIG_COMPANY,
	TEAM,
	MASTER,
];

const SHARING: Condition = {
	about: "experience",
	mode: "boost",
	what: ["技术分享"],
};

export const SHARING_CONDITIONS: Condition[] = [...ROUND2_CONDITIONS, SHARING];

export const CONDITIONS: Condition[] = [RECOMMEND, BIG_COMPANY, TEAM];

export function asQuery(list: readonly Condition[]): QueryCondition[] {
	return compileConditions(list).conditions;
}

export const SPEC: SearchSpec = { query: { conditions: asQuery(CONDITIONS) } };

export const CLAIMS: Claim[] = rolesOf(compileConditions(CONDITIONS)).claims;

export const KEYWORD_SPEC: { conditions: Condition[] } = {
	conditions: conditionsOfKeywords({
		what: ["推荐系统"],
		company: ["某甲科技"],
		department: [],
		school: [],
		minMonths: 24,
	}),
};

export const COVERED: Incomplete = { above: "L7" };

const SCHOOL_E: Condition = {
	about: "person",
	mode: "must",
	field: "school",
	values: ["学校 E"],
};

const EXCLUDING = asQuery([RECOMMEND, EXCLUDE_INTERN]);

const NOBODY_CONDITIONS = asQuery([RECOMMEND, SCHOOL_E]);

const CONTACTED: QueryCondition = {
	id: "sample-contacted",
	label: "半年内联系过",
	mode: "must",
	from: "person",
	where:
		"exists (select 1 from touch t where t.person_id = p.person_id and t.touched_at >= current_date - interval '6 months')",
};

const WITH_CONTACTED = [...asQuery([RECOMMEND]), CONTACTED];

type EmptyCase<K extends EmptyReason["kind"]> = [
	name: string,
	reason: Extract<EmptyReason, { kind: K }>,
	spec: SearchSpec,
];

const EMPTY_CASES: { [K in EmptyReason["kind"]]: EmptyCase<K>[] } = {
	incomplete: [["incomplete", { kind: "incomplete", ...COVERED }, SPEC]],
	unmet: [
		[
			"unmet · 一项没有人",
			{ kind: "unmet", nobody: NOBODY_CONDITIONS.slice(1).map((c) => c.id) },
			{ query: { conditions: NOBODY_CONDITIONS } },
		],
		[
			"unmet · 凑不到一起",
			{ kind: "unmet", nobody: [] },
			{ query: { conditions: asQuery(ROUND2_CONDITIONS) } },
		],
	],
	filtered: [["filtered", { kind: "filtered" }, SPEC]],
	overflowEvidence: [
		[
			"overflowEvidence",
			{ kind: "overflowEvidence", conditions: CLAIMS },
			SPEC,
		],
		[
			"overflowEvidence · 排除",
			{
				kind: "overflowEvidence",
				conditions: rolesOf({ conditions: EXCLUDING }).excludes,
			},
			{ query: { conditions: EXCLUDING } },
		],
	],
	overflowPopulation: [
		["overflowPopulation", { kind: "overflowPopulation" }, SPEC],
	],
	disabledConditions: [
		[
			"disabledConditions",
			{ kind: "disabledConditions", ids: [CONTACTED.id] },
			{ query: { conditions: WITH_CONTACTED } },
		],
		[
			"disabledConditions · 只有这一项",
			{ kind: "disabledConditions", ids: [CONTACTED.id] },
			{ query: { conditions: [CONTACTED] } },
		],
	],
	allDisabled: [
		[
			"allDisabled",
			{ kind: "allDisabled" },
			{ conditions: [{ ...RECOMMEND, off: "user" }] },
		],
	],
	noConditions: [
		["noConditions", { kind: "noConditions" }, { conditions: [] }],
	],
};

export const EMPTIES: EmptyCase<EmptyReason["kind"]>[] =
	Object.values(EMPTY_CASES).flat();
