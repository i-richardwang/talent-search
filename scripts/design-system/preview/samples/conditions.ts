import {
	type ExperienceFields,
	experienceCondition,
	personCondition,
} from "#/kernel/search/fields";
import { conditionsOfKeywords } from "#/kernel/search/keywords";
import { TRUE } from "#/kernel/search/predicate";
import {
	type Claim,
	type QueryCondition,
	rolesOf,
	type SearchSpec,
} from "#/kernel/search/query";
import type { NoListReason } from "#/routes/s/$turnId/-lib/empty-state";

function built(condition: QueryCondition | null): QueryCondition {
	if (!condition) throw new Error("样例写的不成一条条件");
	return condition;
}

export const experience = (fields: ExperienceFields) =>
	built(experienceCondition(fields));

export const school = (name: string) =>
	built(personCondition({ field: "school", values: [name] }));

export const RECOMMEND = experience({ what: ["推荐系统", "推荐算法"] });

export const BIG_COMPANY = experience({
	mode: "boost",
	companyTag: ["大厂"],
	minMonths: 36,
});

export const TEAM = experience({ mode: "boost", what: ["团队管理"] });

export const MASTER = built(
	personCondition({ field: "education", atLeast: "硕士" }),
);

export const EXCLUDE_INTERN = experience({ mode: "exclude", what: ["实习"] });

export const ROUND1_CONDITIONS = [RECOMMEND, BIG_COMPANY];

export const ROUND2_CONDITIONS = [RECOMMEND, BIG_COMPANY, TEAM, MASTER];

const SHARING = experience({ mode: "boost", what: ["技术分享"] });

export const SHARING_CONDITIONS = [...ROUND2_CONDITIONS, SHARING];

export const CONDITIONS = [RECOMMEND, BIG_COMPANY, TEAM];

export const SPEC: SearchSpec = { conditions: CONDITIONS };

export const CLAIMS: Claim[] = rolesOf(SPEC).claims;

const reading = (condition: QueryCondition, criterion: string) => ({
	...condition,
	predicate: TRUE,
	seek: { patterns: condition.seek?.patterns ?? [], criterion },
});

/** 要读过经历才能定去留的一次搜索：一条必须，一条排除。 */
export const LED = reading(
	experience({ what: ["负责推荐"] }),
	"主导过推荐系统",
);

export const INTERN_ONLY = reading(EXCLUDE_INTERN, "只以实习身份参与");

export const JUDGED_SPEC: SearchSpec = { conditions: [LED, INTERN_ONLY] };

export const KEYWORD_SPEC: SearchSpec = {
	conditions: conditionsOfKeywords({
		what: ["推荐系统"],
		company: ["某甲科技"],
		industry: [],
		department: [],
		school: [],
		minMonths: 24,
	}),
};

const SCHOOL_E = school("学校 E");

const CONTACTED: QueryCondition = {
	id: "sample-contacted",
	label: "半年内联系过",
	mode: "must",
	from: "person",
	predicate: {
		kind: "exists",
		relation: "touch",
		where: {
			kind: "compare",
			col: "touched_at",
			op: ">=",
			value: { today: -6, unit: "month" },
		},
	},
};

/** 升级时换不成的旧条件：只剩名称。 */
export const LEGACY: QueryCondition = {
	id: "sample-legacy",
	label: "校名四个字以上",
	mode: "must",
	off: "legacy",
	from: "person",
	predicate: TRUE,
};

type EmptyCase<K extends NoListReason["kind"]> = [
	name: string,
	reason: Extract<NoListReason, { kind: K }>,
	spec: SearchSpec,
];

const EMPTY_CASES: { [K in NoListReason["kind"]]: EmptyCase<K>[] } = {
	unmet: [
		[
			"unmet · 一项没有人",
			{ kind: "unmet", nobody: [SCHOOL_E.id] },
			{ conditions: [RECOMMEND, SCHOOL_E] },
		],
		[
			"unmet · 凑不到一起",
			{ kind: "unmet", nobody: [] },
			{ conditions: ROUND2_CONDITIONS },
		],
	],
	filtered: [["filtered", { kind: "filtered" }, SPEC]],
	allExcluded: [
		[
			"allExcluded",
			{ kind: "allExcluded", excluded: 150, remaining: 320 },
			SPEC,
		],
	],
	overflowEvidence: [
		[
			"overflowEvidence",
			{ kind: "overflowEvidence", conditions: CLAIMS },
			SPEC,
		],
	],
	overflowPopulation: [
		["overflowPopulation", { kind: "overflowPopulation" }, SPEC],
	],
	disabledConditions: [
		[
			"disabledConditions",
			{ kind: "disabledConditions", ids: [CONTACTED.id] },
			{ conditions: [RECOMMEND, CONTACTED] },
		],
		[
			"disabledConditions · 只有这一项",
			{ kind: "disabledConditions", ids: [CONTACTED.id] },
			{ conditions: [CONTACTED] },
		],
	],
	allDisabled: [
		[
			"allDisabled",
			{ kind: "allDisabled" },
			{ conditions: [{ ...RECOMMEND, off: "user" }] },
		],
	],
	allLegacy: [["allLegacy", { kind: "allLegacy" }, { conditions: [LEGACY] }]],
	noConditions: [
		["noConditions", { kind: "noConditions" }, { conditions: [] }],
	],
};

export const EMPTIES: EmptyCase<NoListReason["kind"]>[] =
	Object.values(EMPTY_CASES).flat();
