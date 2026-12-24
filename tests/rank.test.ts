import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
	type Fact,
	facetsOf,
	gapMonths,
	type Pool,
	pageEvidence,
	queueOrder,
	type Ranked,
	rosterOf,
	type Vetoes,
} from "#/capabilities/search/rank";
import { ALL_MODULES } from "#/kernel/modules";
import type { SearchFilters } from "#/kernel/search/params";
import type { Claim } from "#/kernel/search/query";
import {
	type ClaimStanding,
	claimStanding,
	VERIFY_FRONTIER,
	type Verdict,
} from "#/kernel/search/verification";
import {
	BOOST_WEIGHT,
	ENGAGEMENT_WEIGHT,
	ROUTE_WEIGHT,
} from "#/kernel/search/weights";
import { claim } from "./conditions";

// 固定基准日期，避免近因衰减随系统时间变化。
const NOW = new Date(2026, 0, 1);

let nextId = 1;
function fact(p: Partial<Fact> & { personId: string }): Fact {
	return {
		id: nextId++,
		claim: 0,
		route: "role",
		phrase: null,
		engagement: null,
		matchScore: null,
		verdict: p.matchScore ? "fit" : null,
		quote: null,
		reason: null,
		months: 24,
		endDate: null,
		seqL1: "技术",
		seqL2: "算法",
		companyTag: null,
		mainIndustries: [],
		skills: [],
		kind: "internal",
		experienceType: "work",
		level: "",
		levelRank: null,
		recruitment: "",
		education: "",
		educationRank: null,
		schoolTier: "",
		overseas: null,
		...p,
	};
}

const claims = (...modes: Claim["mode"][]): Claim[] =>
	modes.map((mode, i) => claim(`词${i}`, { mode }));

/** 带判据的主张：要读过经历才知道算不算。 */
const judged = (...modes: Claim["mode"][]): Claim[] =>
	modes.map((mode, i) =>
		claim(`词${i}`, { mode, criterion: `真的做过词${i}` }),
	);

/** 名单、不符、进度与分面都从同一份事实算出。 */
function run(
	facts: readonly Fact[],
	t = claims("must"),
	f: SearchFilters = {},
	over: Partial<Pool> = {},
) {
	const pool: Pool = {
		facts,
		population: facts,
		preferred: [],
		vetoes: new Map(),
		...over,
	};
	const queue = queueOrder(pool, t, f, NOW);
	return {
		queue,
		excluded: queue.filter((r) => r.standing === "excluded"),
		...rosterOf(queue),
		facets: facetsOf(pool, t, f, ALL_MODULES),
	};
}

const depthOf = (facts: Fact[], t?: Claim[], f?: SearchFilters) => {
	const { roster: ranked } = run(facts, t, f);
	return ranked[0]?.depth ?? 0;
};

const orderOf = (facts: Fact[], t?: Claim[], f?: SearchFilters) =>
	run(facts, t, f).roster.map((r) => r.personId);

const yearsAgo = (n: number) => `${NOW.getFullYear() - n}-01-01`;

describe("命中来源权重", () => {
	test("岗位、任职记录与主导的技能一样强；其余依次是做过、提到、原文、部门、公司名", () => {
		const strength = (over: Partial<Fact>) =>
			depthOf([fact({ personId: "A", ...over })]);
		const full = strength({ route: "role" });
		assert.equal(strength({ route: "title" }), full);
		assert.equal(strength({ route: "skill", engagement: "主导" }), full);
		assert.equal(
			strength({ route: "skill" }),
			strength({ route: "skill", engagement: "做过" }),
			"没写投入的按做过算",
		);
		const weaker = [
			strength({ route: "skill", engagement: "做过" }),
			strength({ route: "skill", engagement: "提到" }),
			strength({ route: "description" }),
			strength({ route: "department" }),
			strength({ route: "company" }),
		];
		assert.deepEqual(
			weaker,
			[
				ENGAGEMENT_WEIGHT.做过,
				ENGAGEMENT_WEIGHT.提到,
				ROUTE_WEIGHT.description,
				ROUTE_WEIGHT.department,
				ROUTE_WEIGHT.company,
			].map((weight) => full * weight),
		);
		assert.deepEqual(
			weaker,
			weaker.toSorted((a, b) => b - a),
		);
		assert.ok((weaker[0] ?? 0) < full);
	});

	test("写在哪一处压过时长：岗位上写着的一年，排在只在原文或公司名里写到的十年前面", () => {
		assert.deepEqual(
			orderOf([
				fact({ personId: "公司名", route: "company", months: 240 }),
				fact({ personId: "原文", route: "description", months: 120 }),
				fact({
					personId: "做过",
					route: "skill",
					engagement: "做过",
					months: 24,
				}),
				fact({
					personId: "岗位",
					route: "title",
					months: 12,
					endDate: yearsAgo(5),
				}),
			]),
			["岗位", "做过", "原文", "公司名"],
		);
	});
});

describe("投入档", () => {
	test("同一个技能，负责的排在做过的前面，做过的排在只说熟悉的前面", () => {
		assert.deepEqual(
			orderOf([
				fact({ personId: "A", route: "skill", engagement: "提到" }),
				fact({ personId: "B", route: "skill", engagement: "主导" }),
				fact({ personId: "C", route: "skill", engagement: "做过" }),
			]),
			["B", "C", "A"],
		);
	});

	test("没判出档的技能按做过算", () => {
		const unknown = depthOf([fact({ personId: "A", route: "skill" })]);
		const did = depthOf([
			fact({ personId: "A", route: "skill", engagement: "做过" }),
		]);
		assert.equal(unknown, did);
	});

	test("一段里同时有负责和熟悉的写法时取负责那条", () => {
		const { roster: ranked } = run([
			fact({ id: 900, personId: "A", route: "skill", engagement: "提到" }),
			fact({ id: 900, personId: "A", route: "skill", engagement: "主导" }),
		]);
		const only = depthOf([
			fact({ personId: "A", route: "skill", engagement: "主导" }),
		]);
		assert.equal(ranked[0]?.depth, only);
	});

	test("投入档只给技能打折：任职记录排在只说熟悉的技能前面", () => {
		assert.deepEqual(
			orderOf([
				fact({ personId: "A", route: "skill", engagement: "提到" }),
				fact({ personId: "B", route: "role" }),
			]),
			["B", "A"],
		);
	});
});

describe("同一段", () => {
	test("同一段有几条说法命中时月份和段数都只算一次", () => {
		const both = run([
			fact({ personId: "A", id: 7 }),
			fact({ personId: "A", id: 7, route: "skill", engagement: "主导" }),
		]);
		const one = depthOf([fact({ personId: "A", id: 7 })]);
		assert.equal(both.roster[0]?.depth, one);
		assert.deepEqual(both.roster[0]?.basis[0], {
			months: 24,
			endDate: null,
			segments: 1,
		});
	});
});

describe("时长", () => {
	test("累计，不是取最长的一段", () => {
		const split = depthOf([
			fact({ personId: "A", months: 24 }),
			fact({ personId: "A", months: 24 }),
		]);
		const single = depthOf([fact({ personId: "B", months: 24 })]);
		assert.ok(split > single, "两段 24 个月必须高于一段 24 个月");
	});

	test("没有封顶线，三年以上仍然分得开", () => {
		const a = depthOf([fact({ personId: "A", months: 36 })]);
		const b = depthOf([fact({ personId: "B", months: 120 })]);
		const c = depthOf([fact({ personId: "C", months: 240 })]);
		assert.ok(a < b && b < c, `${a} < ${b} < ${c}`);
	});

	test("有界：再长也到不了满分，长经历不会碾压一切", () => {
		const huge = depthOf([fact({ personId: "A", months: 100_000 })]);
		assert.ok(huge < 1, `${huge} 必须小于 1`);
	});

	test("取值范围放满：三个月和八年分得开", () => {
		const short = depthOf([fact({ personId: "A", months: 3 })]);
		const long = depthOf([fact({ personId: "B", months: 96 })]);
		assert.ok(long > short * 5, `${long} 对 ${short}：时长不该只是装饰`);
		assert.ok(short > 0, "很短的经历也不归零");
	});
});

describe("近因", () => {
	test("日期按日历年月计算，不受 UTC 日期在负时区回退一天影响", () => {
		const previous = process.env.TZ;
		process.env.TZ = "America/Los_Angeles";
		try {
			assert.equal(gapMonths("2025-01-01", new Date(2026, 0, 1)), 12);
		} finally {
			if (previous === undefined) delete process.env.TZ;
			else process.env.TZ = previous;
		}
	});

	test("无效日期不当成仍在职", () => {
		assert.throws(() => gapMonths("not-a-date", NOW), /无效结束日期/);
	});

	test("还在做的高于早就不做的", () => {
		const now = depthOf([fact({ personId: "A" })]);
		const old = depthOf([fact({ personId: "B", endDate: yearsAgo(3) })]);
		assert.ok(now > old);
	});

	test("越久越低，但不归零——四十年前干过也还是干过", () => {
		const three = depthOf([fact({ personId: "A", endDate: yearsAgo(3) })]);
		const ten = depthOf([fact({ personId: "B", endDate: yearsAgo(10) })]);
		const ancient = depthOf([fact({ personId: "C", endDate: yearsAgo(40) })]);
		assert.ok(three > ten && ten > ancient);
		assert.ok(ancient > 0);
	});

	test("多段里取最近的那一段：回到这个方向就算还在做", () => {
		const back = depthOf([
			fact({ personId: "A", months: 12, endDate: yearsAgo(10) }),
			fact({ personId: "A", months: 12 }),
		]);
		const gone = depthOf([
			fact({ personId: "B", months: 12, endDate: yearsAgo(10) }),
			fact({ personId: "B", months: 12, endDate: yearsAgo(9) }),
		]);
		assert.ok(back > gone);
	});
});

describe("人的偏好", () => {
	test("满足的人每条各乘一次加分的份量，不满足的什么都不乘", () => {
		const facts = [fact({ personId: "A" }), fact({ personId: "B" })];
		const plain = run(facts).roster;
		const { roster: ranked } = run(
			facts,
			claims("must"),
			{},
			{
				preferred: [new Set(["B"]), new Set(["A", "B"])],
			},
		);
		assert.equal(ranked[0]?.personId, "B");
		assert.equal(ranked[1]?.personId, "A");
		assert.equal(ranked[1]?.depth, (plain[0]?.depth ?? 0) * (1 + BOOST_WEIGHT));
		assert.equal(
			ranked[0]?.depth,
			(plain[0]?.depth ?? 0) * (1 + BOOST_WEIGHT) ** 2,
		);
	});
});

describe("累计时长的门槛", () => {
	const three: Claim = claim("词0", { minMonths: 36 });

	test("判的是累计：两段各二十个月的人过得了三年，一段二十个月的过不了", () => {
		const facts = [
			fact({ personId: "A", months: 20 }),
			fact({ personId: "A", months: 20 }),
			fact({ personId: "B", months: 20 }),
		];
		assert.deepEqual(
			run(facts, [three]).roster.map((r) => r.personId),
			["A"],
		);
	});

	test("加分的主张不够时长就不加分，人还在；依据和证据段也不留", () => {
		const facts = [
			fact({ personId: "A", claim: 0 }),
			fact({ personId: "A", claim: 1, months: 12 }),
			fact({ personId: "B", claim: 0 }),
		];
		const list: Claim[] = [
			claims("must")[0] as Claim,
			{ ...three, mode: "boost" },
		];
		const { roster: ranked } = run(facts, list);
		assert.equal(ranked.length, 2);
		assert.equal(
			ranked[0]?.depth,
			ranked[1]?.depth,
			"十二个月够不上三年，A 不该被抬",
		);
		assert.equal(ranked.find((r) => r.personId === "A")?.basis[1], null);
		const shown = pageEvidence(facts, list, {}, new Set(["A"])).get("A") ?? [];
		assert.deepEqual(
			shown.map((f) => f.claim),
			[0],
		);
	});
});

describe("排名依据", () => {
	test("逐条主张的依据保留实际参与打分的累计时长与最近时间", () => {
		const facts = [
			fact({ personId: "A", months: 60, endDate: "2019-01-01" }),
			fact({ personId: "A", months: 48, endDate: "2020-01-01" }),
			fact({ personId: "A", months: 36, endDate: "2021-01-01" }),
			fact({ personId: "A", months: 1, endDate: null }),
		];
		const { roster: ranked } = run(facts);
		assert.deepEqual(ranked[0]?.basis, [
			{
				months: 145,
				endDate: null,
				segments: 4,
			},
		]);

		const shown =
			pageEvidence(facts, claims("must"), {}, new Set(["A"])).get("A") ?? [];
		assert.equal(shown.length, 4, "算数的段一段不少，详情要把每一段都标出来");
	});

	test("没有命中的加分主张保留空依据", () => {
		const { roster: ranked } = run(
			[fact({ personId: "A", claim: 0 })],
			claims("must", "boost"),
		);
		assert.deepEqual(ranked[0]?.basis, [
			{
				months: 24,
				endDate: null,
				segments: 1,
			},
			null,
		]);
	});

	test("全部证据段共同累计，不分哪一类：一段简历里提过的算法经历也是算法经历", () => {
		const { roster: ranked } = run([
			fact({ personId: "A", route: "skill", engagement: "提到", months: 12 }),
			fact({ personId: "A", route: "title", months: 18 }),
			fact({ personId: "A", route: "description", months: 60 }),
		]);
		assert.equal(ranked[0]?.basis[0]?.months, 90);
	});

	test("累计横跨公司内与外部时，月份和段数一起累计", () => {
		const mixed = run([
			fact({ personId: "A", kind: "external", months: 24 }),
			fact({ personId: "A", kind: "internal", months: 12 }),
		]);
		assert.deepEqual(mixed.roster[0]?.basis[0], {
			months: 36,
			endDate: null,
			segments: 2,
		});

		const pure = run([
			fact({ personId: "A", kind: "external", months: 24 }),
			fact({ personId: "A", kind: "external", months: 12 }),
		]);
		assert.deepEqual(pure.roster[0]?.basis, mixed.roster[0]?.basis);
	});

	test("原文捞到的段同样进入累计时长和段数", () => {
		const { roster: ranked } = run([
			fact({ personId: "A", route: "title", kind: "external", months: 24 }),
			fact({
				personId: "A",
				route: "description",
				kind: "internal",
				months: 240,
			}),
		]);
		assert.equal(ranked[0]?.basis[0]?.segments, 2);
		assert.equal(ranked[0]?.basis[0]?.months, 264);
	});
});

describe("必须与加分", () => {
	const two = claims("must", "must");

	test("缺一条必须的主张就整个不算数", () => {
		const { roster: ranked } = run(
			[fact({ personId: "A", claim: 0 }), fact({ personId: "B", claim: 1 })],
			two,
		);
		assert.deepEqual(
			ranked.map((r) => r.personId),
			[],
			"两个人各命中一个词，AND 语义下一个都不该留",
		);
	});

	test("必须的主张之间深度相乘：一条浅，整个人被压下去", () => {
		const facts = [
			fact({ personId: "A", claim: 0 }),
			fact({ personId: "A", claim: 1, route: "skill", engagement: "提到" }),
			fact({ personId: "B", claim: 0 }),
			fact({ personId: "B", claim: 1, route: "description" }),
		];
		assert.deepEqual(orderOf(facts, two), ["A", "B"]);
		const { roster: ranked } = run(facts, two);
		const a = ranked.find((r) => r.personId === "A");
		const b = ranked.find((r) => r.personId === "B");
		assert.ok(
			Math.abs(
				(b?.depth ?? 0) -
					((a?.depth ?? 0) / ENGAGEMENT_WEIGHT.提到) * ROUTE_WEIGHT.description,
			) < 1e-12,
		);
	});

	test("加分的主张不命中也留下，命中就往上抬", () => {
		const t = claims("must", "boost");
		const { roster: ranked } = run(
			[
				fact({ personId: "A", claim: 0 }),
				fact({ personId: "A", claim: 1 }),
				fact({ personId: "B", claim: 0 }),
			],
			t,
		);
		assert.deepEqual(
			ranked.map((r) => r.personId),
			["A", "B"],
			"命中加分主张的人在前，没命中的仍然在结果里",
		);
	});

	test("只有简历里写的证据的人照样算命中", () => {
		const claimed = [fact({ personId: "B", claim: 0, route: "description" })];
		assert.equal(run(claimed, claims("must")).roster.length, 1);
	});
});

describe("分面与名次是同一个计数方法", () => {
	const facts = [
		fact({ personId: "A", seqL1: "技术", seqL2: "算法", level: "P6" }),
		fact({ personId: "B", seqL1: "技术", seqL2: "算法", level: "P7" }),
		fact({ personId: "C", seqL1: "运营", seqL2: "渠道", level: "P7" }),
	];

	test("分面数的是这次检索里的人，加起来对得上总数", () => {
		const { facets, roster } = run(facts);
		assert.equal(roster.length, 3);
		assert.equal(facets.seq.find((s) => s.value.l2 === "算法")?.n, 2);
		assert.deepEqual(facets.level, [
			{ value: "P6", n: 1 },
			{ value: "P7", n: 2 },
		]);
	});

	test("算某一维时去掉这一维自己的筛选，否则选中之后就切不动了", () => {
		const { facets, roster } = run(facts, claims("must"), {
			seq: [{ l1: "技术", l2: "算法" }],
		});
		assert.equal(roster.length, 2, "结果是被筛过的");
		assert.equal(
			facets.seq.find((s) => s.value.l2 === "渠道")?.n,
			1,
			"别的序列还得看得见、点得动",
		);
	});

	test("一维之内多选是「或」：两个职级都要，人就是两个职级的并集", () => {
		const both = run(facts, claims("must"), { level: ["P6", "P7"] });
		const p6 = run(facts, claims("must"), { level: ["P6"] });
		const p7 = run(facts, claims("must"), { level: ["P7"] });
		assert.equal(both.roster.length, p6.roster.length + p7.roster.length);
	});

	test("维度之间是「与」：两维各选一项，人得同时满足", () => {
		const { roster } = run(facts, claims("must"), {
			level: ["P7"],
			seq: [{ l1: "技术", l2: "渠道" }],
		});
		assert.equal(roster.length, 0, "没有人既是 P7 又在这条序列上");
	});

	test("跟人走的维度同样减少别的维度的计数", () => {
		const { facets, roster } = run(facts, claims("must"), { level: ["P7"] });
		assert.equal(roster.length, 2);
		assert.equal(facets.seq.find((s) => s.value.l2 === "算法")?.n, 1);
		assert.equal(facets.level.find((l) => l.value === "P6")?.n, 1);
	});

	test("空的人员属性不是一个可点的选项", () => {
		const { facets } = run([fact({ personId: "A" })]);
		assert.deepEqual(facets.level, []);
		assert.deepEqual(facets.recruitment, []);
	});

	test("和这次查询无关的值不进列表", () => {
		const { facets } = run(facts);
		assert.ok(facets.seq.every((s) => s.n > 0));
	});

	test("被别的维度挤到 0 的选项留在原地，不消失", () => {
		const { facets } = run(facts, claims("must"), { level: ["P6"] });
		assert.equal(facets.seq.find((s) => s.value.l2 === "渠道")?.n, 0);
	});

	test("人数并列时按值稳定排序，不随事实输入顺序变化", () => {
		const tied = [
			fact({
				personId: "A",
				seqL1: "运营",
				seqL2: "渠道",
				companyTag: "大厂",
				kind: "external",
			}),
			fact({
				personId: "B",
				seqL1: "技术",
				seqL2: "算法",
				companyTag: "外企",
				kind: "internal",
			}),
		];
		const project = (input: Fact[]) => {
			const facets = run(input).facets;
			return {
				seq: facets.seq.map((item) => `${item.value.l1}/${item.value.l2}`),
				companyTag: facets.companyTag.map((item) => item.value),
				kind: facets.kind.map((item) => item.value),
			};
		};
		assert.deepEqual(project(tied), project([...tied].reverse()));
	});
});

describe("只有人的条件的人群排序", () => {
	const facts = [
		fact({ personId: "B", seqL2: "算法", kind: "external", level: "P7" }),
		fact({ personId: "A", seqL2: "算法", kind: "internal", level: "P6" }),
		fact({ personId: "A", seqL2: "渠道", kind: "external", level: "P6" }),
	];

	test("没有经历主张时按工号稳定排序，不制造分数", () => {
		const result = run([], [], {}, { population: facts });
		assert.deepEqual(
			result.roster.map((row) => row.personId),
			["A", "B"],
		);
		assert.equal(result.roster.length, 2);
	});

	test("筛选要求同一经历段满足，分面仍去掉自己的维度", () => {
		const result = run(
			[],
			[],
			{ seq: [{ l1: "技术", l2: "算法" }], kind: "external" },
			{ population: facts },
		);
		assert.deepEqual(
			result.roster.map((row) => row.personId),
			["B"],
		);
		assert.equal(
			result.facets.kind.find((item) => item.value === "internal")?.n,
			1,
		);
		assert.equal(
			result.facets.seq.find((item) => item.value.l2 === "渠道")?.n,
			1,
		);
	});
});

describe("同分的顺序是确定的", () => {
	test("同深按工号，两次求值结果一致", () => {
		const facts = ["C", "A", "B"].map((personId) => fact({ personId }));
		const once = run(facts).roster.map((r) => r.personId);
		const twice = run([...facts].reverse()).roster.map((r) => r.personId);
		assert.deepEqual(once, ["A", "B", "C"]);
		assert.deepEqual(twice, once);
	});
});

const ids = (rows: readonly Ranked[]) => rows.map((r) => r.personId);

const fit = (personId: string, score: number, over: Partial<Fact> = {}) =>
	fact({ personId, verdict: "fit", matchScore: score, ...over });
const borderline = (
	personId: string,
	score: number,
	over: Partial<Fact> = {},
) => fact({ personId, verdict: "borderline", matchScore: score, ...over });
const unfit = (personId: string, over: Partial<Fact> = {}) =>
	fact({ personId, verdict: "unfit", ...over });

/** 每个人在唯一一条排除项上的各段结论；没列的人一段也没命中。 */
const vetoes = (
	personIds: readonly string[],
	hits: Record<string, (Verdict | null)[]>,
): Vetoes =>
	new Map(
		personIds.map((id): [string, ClaimStanding[]] => [
			id,
			[
				claimStanding(
					"exclude",
					(hits[id] ?? []).map((verdict) => ({ verdict, score: null })),
				),
			],
		]),
	);
const runVetoed = (
	facts: Fact[],
	hits: Record<string, (Verdict | null)[]>,
	t = judged("must"),
	f: SearchFilters = {},
) =>
	run(facts, t, f, {
		vetoes: vetoes([...new Set(facts.map((x) => x.personId))], hits),
	});

describe("名单、不符与未读", () => {
	test("带判据的必须项：全部读完且有一段成立才上名单，全部不符归入不符，其余都算未读", () => {
		const facts = [
			fit("符合", 80),
			unfit("符合"),
			borderline("边界", 40),
			unfit("不符"),
			unfit("不符"),
			fact({ personId: "没读" }),
			fit("读了一半", 95),
			fact({ personId: "读了一半" }),
			unfit("不符加没读"),
			fact({ personId: "不符加没读" }),
		];
		const pool = run(facts, judged("must"));
		assert.deepEqual(ids(pool.roster), ["符合", "边界"]);
		assert.deepEqual(ids(pool.excluded), ["不符"]);
		assert.equal(pool.queue.length, 6);
		assert.deepEqual(pool.reading, {
			excluded: 1,
			unread: 3,
			remaining: 3,
			frontier: 6,
			frontierUnread: 3,
		});
	});

	test("一条必须项已确定不符就归入不符，不等其余条件读完；有一条没读完就不算确认", () => {
		const facts = [
			unfit("A"),
			fact({ personId: "A", claim: 1 }),
			fit("B", 90),
			fact({ personId: "B", claim: 1 }),
			fit("C", 90),
			borderline("C", 30, { claim: 1 }),
		];
		const pool = run(facts, judged("must", "must"));
		assert.deepEqual(ids(pool.excluded), ["A"]);
		assert.deepEqual(ids(pool.roster), ["C"]);
		assert.equal(pool.reading.unread, 1);
	});

	test("排除项：踩中一段即归入不符；还有段没读完不能上名单；全部不成立或没有命中段的留下", () => {
		const people = ["踩中", "没读完", "没踩", "没命中", "拿不准"];
		const pool = runVetoed(
			people.map((id) => fit(id, 80)),
			{
				踩中: ["fit", null],
				没读完: ["unfit", null],
				没踩: ["unfit", "unfit"],
				拿不准: ["borderline"],
			},
		);
		assert.deepEqual(ids(pool.excluded), ["踩中"]);
		assert.deepEqual(ids(pool.roster), ["没命中", "没踩", "拿不准"]);
		assert.equal(pool.reading.unread, 1);
	});

	test("没有约束性判据时名单就是全部候选人；加分项没读完只算还可接着核验，不影响谁在名单上", () => {
		const plain = run([fact({ personId: "A" }), fact({ personId: "B" })]);
		assert.equal(plain.roster.length, 2);
		assert.deepEqual(plain.reading, {
			excluded: 0,
			unread: 0,
			remaining: 0,
			frontier: 2,
			frontierUnread: 0,
		});
		const [must] = claims("must");
		const [, boost] = judged("must", "boost");
		assert.ok(must && boost);
		const pool = run(
			[
				fact({ personId: "A" }),
				unfit("A", { claim: 1 }),
				fact({ personId: "B" }),
				fact({ personId: "B", claim: 1 }),
				fact({ personId: "C" }),
			],
			[must, boost],
		);
		assert.equal(pool.roster.length, 3);
		assert.deepEqual(pool.reading, {
			excluded: 0,
			unread: 0,
			remaining: 1,
			frontier: 3,
			frontierUnread: 1,
		});
	});

	test("已归入不符的人不再算待读，加分项也不必看", () => {
		const pool = run(
			[unfit("A"), fact({ personId: "A", claim: 1 })],
			judged("must", "boost"),
		);
		assert.equal(pool.queue[0]?.unsettled, false);
		assert.equal(pool.reading.frontierUnread, 0);
	});

	test("分面只数名单上的人，和总数对得上；不符与未读的人不计入", () => {
		const facts = [
			fit("A", 80, { level: "P6" }),
			unfit("B", { level: "P6" }),
			fact({ personId: "C", level: "P6" }),
			fit("D", 80, { level: "P7" }),
		];
		const pool = run(facts, judged("must"));
		assert.equal(pool.roster.length, 2);
		assert.deepEqual(pool.facets.level, [
			{ value: "P6", n: 1 },
			{ value: "P7", n: 1 },
		]);
		for (const { value, n } of pool.facets.level)
			assert.equal(
				run(facts, judged("must"), { level: [value] }).roster.length,
				n,
			);
		const partly = run(
			[
				fit("A", 80, { kind: "external", companyTag: "大厂" }),
				fact({ personId: "A", kind: "internal" }),
			],
			judged("must"),
		);
		assert.equal(partly.roster.length, 0);
		assert.deepEqual(partly.facets.companyTag, [], "只读完一段的人也不计入");
		assert.deepEqual(partly.facets.kind, []);
		const vetoed = runVetoed(
			[fit("A", 80, { level: "P6" }), fit("D", 80, { level: "P7" })],
			{ D: ["fit"] },
		);
		assert.deepEqual(vetoed.facets.level, [{ value: "P6", n: 1 }]);
	});
});

describe("筛选后的分面", () => {
	/** 某个取值「选上它」之后名单上真有几个人。 */
	const listed = (facts: Fact[], t: Claim[], f: SearchFilters) =>
		run(facts, t, f).roster.length;

	test("收窄筛选把没读完的段筛掉，人得到确认时，他的取值出现在选项里且数得到他", () => {
		const facts = [
			fit("A", 80, { level: "P6", kind: "external", companyTag: "大厂" }),
			fact({ personId: "A", level: "P6", kind: "internal" }),
		];
		const all = run(facts, judged("must"));
		assert.equal(all.reading.unread, 1);
		assert.deepEqual(all.facets.level, []);
		const narrowed = run(facts, judged("must"), { kind: "external" });
		assert.deepEqual(ids(narrowed.roster), ["A"]);
		assert.deepEqual(narrowed.facets.level, [{ value: "P6", n: 1 }]);
		assert.deepEqual(narrowed.facets.companyTag, [{ value: "大厂", n: 1 }]);
		assert.deepEqual(narrowed.facets.kind, [{ value: "external", n: 1 }]);
	});

	test("几个取值合起来才够时长：选中的取值都数得到这个人，单选任何一个都没有人", () => {
		const three = claim("词0", { minMonths: 36, criterion: "真的做过" });
		const facts = [
			fit("A", 95, { months: 20, companyTag: "大厂" }),
			fit("A", 95, { months: 20, companyTag: "外企" }),
		];
		const both = run(facts, [three], { companyTag: ["大厂", "外企"] });
		assert.equal(both.roster.length, 1);
		assert.deepEqual(
			both.facets.companyTag.map((o) => [o.value, o.n]).sort(),
			[
				["大厂", 1],
				["外企", 1],
			].sort(),
		);
		assert.equal(listed(facts, [three], { companyTag: ["大厂"] }), 0);
		// 哪一个取值单独选都留不下他，人数写 0；取值仍要列出来，不然 HR 不知道这两样能一起选。
		for (const f of [{}, { kind: "internal" }] satisfies SearchFilters[]) {
			const open = run(facts, [three], f);
			assert.equal(open.roster.length, 1);
			assert.deepEqual(open.facets.companyTag, [
				{ value: "大厂", n: 0 },
				{ value: "外企", n: 0 },
			]);
		}
		// 先选了一样，另一样还在，再选上就有人。
		assert.deepEqual(
			run(facts, [three], { companyTag: ["大厂"] }).facets.companyTag,
			[
				{ value: "大厂", n: 0 },
				{ value: "外企", n: 0 },
			],
		);
	});

	test("只能单选的维不列选了也没人的取值；名单之外的人与不符的段，取值不进多选项", () => {
		const three = claim("词0", { minMonths: 36, criterion: "真的做过" });
		const facts = [
			fit("A", 95, { months: 20, kind: "internal", companyTag: "大厂" }),
			fit("A", 95, { months: 20, kind: "external", companyTag: "外企" }),
			unfit("A", { months: 20, companyTag: "国企" }),
			fact({ personId: "B", months: 60, companyTag: "独角兽" }),
			unfit("C", { months: 60, companyTag: "创业公司" }),
		];
		const { roster, facets } = run(facts, [three]);
		assert.deepEqual(ids(roster), ["A"]);
		assert.deepEqual(facets.kind, []);
		assert.deepEqual(
			facets.companyTag.map((o) => o.value),
			["大厂", "外企"],
		);
	});

	test("手填的经历时长不在预设档位里，照样数得到人；预设档位各数各的", () => {
		const facts = [
			fit("A", 90, { months: 10 }),
			fit("B", 90, { months: 40 }),
			fit("C", 90, { months: 5 }),
		];
		const nine = run(facts, judged("must"), { minMonths: 9 });
		assert.deepEqual(ids(nine.roster).sort(), ["A", "B"]);
		assert.deepEqual(
			nine.facets.minMonths.find((o) => o.value === 9),
			{ value: 9, n: 2 },
		);
		for (const { value, n } of nine.facets.minMonths)
			assert.equal(n, listed(facts, judged("must"), { minMonths: value }));
		const only = run([fit("A", 90, { months: 10 })], judged("must"), {
			minMonths: 9,
		});
		assert.deepEqual(only.facets.minMonths, [
			{ value: 6, n: 1 },
			{ value: 9, n: 1 },
		]);
	});

	test("没选中的取值写几个人，换成它就真有几个人；没选过的维再选上也一样", () => {
		const verdicts = ["fit", "unfit", null, "borderline"] as const;
		const facts = Array.from({ length: 60 }, (_, i) => {
			const verdict = verdicts[(i * 7) % 4] ?? null;
			return fact({
				personId: String(i % 24).padStart(2, "0"),
				claim: 0,
				verdict,
				matchScore:
					verdict === "fit" ? 90 : verdict === "borderline" ? 40 : null,
				kind: i % 3 ? "external" : "internal",
				companyTag: ["大厂", "外企", null][i % 3] ?? null,
				level: ["P6", "P7"][(i % 24) % 2] ?? "",
			});
		});
		const list = judged("must");
		const filters: SearchFilters[] = [
			{},
			{ level: ["P6"] },
			{ kind: "external" },
			{ level: ["P7"], companyTag: ["大厂"] },
		];
		for (const f of filters) {
			const { facets, roster } = run(facts, list, f);
			for (const { value, n } of facets.level)
				if (!f.level?.includes(value))
					assert.equal(n, listed(facts, list, { ...f, level: [value] }));
			for (const { value, n } of facets.companyTag)
				if (!f.companyTag?.includes(value))
					assert.equal(n, listed(facts, list, { ...f, companyTag: [value] }));
			for (const { value, n } of facets.kind)
				if (f.kind !== value)
					assert.equal(n, listed(facts, list, { ...f, kind: value }));
			// 名单上每个人的职级都在选项里，且人数加得起来。
			if (!f.level)
				assert.equal(
					facets.level.reduce((sum, o) => sum + o.n, 0),
					roster.length,
				);
		}
	});
});

describe("先看谁", () => {
	const queueOf = (facts: Fact[], t = judged("must")) =>
		ids(run(facts, t).queue);

	test("命中档位压过时长：岗位与主导的技能 > 做过 > 只提到或只写在原文里", () => {
		assert.deepEqual(
			queueOf([
				fact({ personId: "原文", route: "description", months: 240 }),
				fact({
					personId: "提到",
					route: "skill",
					engagement: "提到",
					months: 120,
				}),
				fact({
					personId: "做过",
					route: "skill",
					engagement: "做过",
					months: 60,
				}),
				fact({
					personId: "主导",
					route: "skill",
					engagement: "主导",
					months: 2,
				}),
				fact({ personId: "岗位", route: "title", months: 3 }),
			]),
			["岗位", "主导", "做过", "原文", "提到"],
		);
	});

	test("一段里同时做过全部必须项的，排在分散几段拼起来的前面，哪怕后者写得更明确、做得更久", () => {
		const musts = judged("must", "must", "must");
		const together = [0, 1, 2].map((claim) =>
			fact({
				id: 9_001,
				personId: "同一段",
				claim,
				route: "description",
				months: 6,
			}),
		);
		const partly = [0, 1, 2].map((claim) =>
			fact({
				id: claim < 2 ? 9_002 : 9_003,
				personId: "凑两段",
				claim,
				months: 60,
			}),
		);
		const scattered = [0, 1, 2].map((claim) =>
			fact({ personId: "三段拼", claim, months: 240 }),
		);
		const { queue } = run([...scattered, ...partly, ...together], musts);
		assert.deepEqual(
			queue.map((r) => [r.personId, r.sameSegment]),
			[
				["同一段", 3],
				["凑两段", 2],
				["三段拼", 1],
			],
		);
	});

	test("同段覆盖只数必须项：加分项落在哪一段都不算，同一条说法命中几次也只算一次", () => {
		const facts = [
			fact({ id: 9_101, personId: "A" }),
			fact({ id: 9_101, personId: "A", route: "description" }),
			fact({ id: 9_101, personId: "A", claim: 1 }),
		];
		const same = (...modes: Claim["mode"][]) =>
			run(facts, judged(...modes)).queue[0]?.sameSegment;
		assert.equal(same("must", "boost"), 1);
		assert.equal(same("must", "must"), 2);
		assert.equal(same("boost", "boost"), 0);
	});

	test("多条必须项看最弱的一条；没有必须项时看加分项里最强的一条；只有排除项时不分档", () => {
		const both = [
			fact({ personId: "A", months: 240 }),
			fact({
				personId: "A",
				claim: 1,
				route: "skill",
				engagement: "提到",
				months: 240,
			}),
			...["B"].flatMap((personId) => [
				fact({ personId, route: "skill", engagement: "做过", months: 3 }),
				fact({
					personId,
					claim: 1,
					route: "skill",
					engagement: "做过",
					months: 3,
				}),
			]),
		];
		const musts = run(both, judged("must", "must")).queue;
		assert.deepEqual(
			musts.map((r) => [r.personId, r.hitClass]),
			[
				["B", 2],
				["A", 1],
			],
		);
		const boosts = run(both, judged("boost", "boost")).queue;
		assert.deepEqual(
			boosts.map((r) => [r.personId, r.hitClass]),
			[
				["A", 3],
				["B", 2],
			],
		);
		const people = [fact({ personId: "A" })];
		const only = run(
			[],
			[],
			{},
			{
				population: people,
				vetoes: vetoes(["A"], { A: [null] }),
			},
		);
		assert.equal(only.queue[0]?.hitClass, 0);
		assert.equal(only.reading.unread, 1);
	});

	test("同档内看时长、近因与满足的偏好，再按编号", () => {
		const facts = [
			fact({ personId: "D", months: 12 }),
			fact({ personId: "C", months: 12 }),
			fact({ personId: "B", months: 60, endDate: yearsAgo(20) }),
			fact({ personId: "A", months: 60 }),
			fact({ personId: "E", months: 12 }),
		];
		const pool = run(
			facts,
			judged("must"),
			{},
			{
				preferred: [new Set(["E"])],
			},
		);
		assert.deepEqual(ids(pool.queue), ["A", "E", "C", "D", "B"]);
	});

	test("没有经历可读的人排在最后，不占核验的位置", () => {
		const people = ["A", "B", "C"].map((personId) => fact({ personId }));
		const hits = vetoes(["A", "B", "C"], { C: [null] });
		const only = run([], [], {}, { population: people, vetoes: hits });
		assert.deepEqual(ids(only.queue), ["C", "A", "B"]);
		assert.deepEqual(
			only.queue.map((r) => r.unsettled),
			[true, false, false],
		);
		const settled = run(
			[],
			[],
			{},
			{
				population: people,
				vetoes: vetoes(["A", "B", "C"], { C: ["unfit"] }),
			},
		);
		assert.deepEqual(ids(settled.queue), ids(only.queue), "读完也不挪位置");
	});

	test("与核验结论无关：读到一半、读完、重读，先后都不变", () => {
		const blank = Array.from({ length: 40 }, (_, i) =>
			fact({
				personId: String(i).padStart(2, "0"),
				months: 1 + ((i * 37) % 90),
				route: i % 3 === 0 ? "description" : "role",
			}),
		);
		const settle = (upto: number) =>
			blank.map((f, i) => {
				if (i >= upto) return f;
				const verdict = (["unfit", "fit", "borderline"] as const)[i % 3];
				return {
					...f,
					verdict: verdict ?? null,
					matchScore: verdict === "unfit" ? null : verdict === "fit" ? 75 : 5,
				};
			});
		const before = queueOf(blank);
		for (const upto of [1, 13, 40])
			assert.deepEqual(queueOf(settle(upto)), before);
	});

	test("自动核验只覆盖最前的 150 人，读完不往后补", () => {
		const facts = Array.from({ length: 200 }, (_, i) =>
			fact({ personId: String(i).padStart(3, "0") }),
		);
		const fresh = run(facts, judged("must"));
		assert.equal(VERIFY_FRONTIER, 150);
		assert.deepEqual(fresh.reading, {
			excluded: 0,
			unread: 200,
			remaining: 200,
			frontier: 150,
			frontierUnread: 150,
		});
		const done = run(
			facts.map((f, i) => (i < 150 ? { ...f, verdict: "unfit" as const } : f)),
			judged("must"),
		);
		assert.deepEqual(done.reading, {
			excluded: 150,
			unread: 50,
			remaining: 50,
			frontier: 150,
			frontierUnread: 0,
		});
	});
});

describe("名单先后", () => {
	test("同分同结论的人：先看几条必须项是不是同一段里做的，再看写在哪一处，最后才比时长", () => {
		const person = (
			personId: string,
			segments: [number, number],
			over: Partial<Fact>,
		) => segments.map((id, claim) => fit(personId, 80, { id, claim, ...over }));
		const { roster } = run(
			[
				...person("分散很久", [9_201, 9_202], { months: 240 }),
				...person("同段原文", [9_203, 9_203], {
					route: "description",
					months: 120,
				}),
				...person("同段岗位", [9_204, 9_204], { months: 12 }),
				...person("分数高", [9_205, 9_206], { matchScore: 85, months: 1 }),
			],
			judged("must", "must"),
		);
		assert.deepEqual(ids(roster), [
			"分数高",
			"同段岗位",
			"同段原文",
			"分散很久",
		]);
	});

	test("被判不符的强命中或同段命中不再抬高名单先后，但不影响核验队列顺序", () => {
		const both = (
			personId: string,
			segments: [number, number],
			over: Partial<Fact>,
		) =>
			segments.map((id, claim) =>
				fact({ personId, id, claim, route: "title", ...over }),
			);
		const fitting = { verdict: "fit", matchScore: 80 } as const;
		const facts = [
			// 两个「虚高」的同段岗位都被判不符，真正符合的一个只写在原文里，一个分散在两段，时长都远超「扎实」。
			...both("虚高原文", [9_301, 9_301], { verdict: "unfit", months: 60 }),
			...both("虚高原文", [9_302, 9_302], {
				...fitting,
				route: "description",
				months: 120,
			}),
			...both("虚高分散", [9_303, 9_303], { verdict: "unfit", months: 60 }),
			...both("虚高分散", [9_304, 9_305], { ...fitting, months: 120 }),
			...both("扎实", [9_306, 9_306], { ...fitting, months: 1 }),
		];
		const { queue, roster } = run(facts, judged("must", "must"));
		assert.deepEqual(
			queue.map((r) => [r.sameSegment, r.hitClass]),
			[
				[2, 3],
				[2, 3],
				[2, 3],
			],
			"先看谁不看结论，三个人的命中一样强",
		);
		assert.equal(ids(queue).at(-1), "扎实");
		assert.deepEqual(
			roster.map((r) => [r.personId, r.holdingSameSegment, r.holdingHitClass]),
			[
				["扎实", 2, 3],
				["虚高原文", 2, 1],
				["虚高分散", 1, 3],
			],
		);
		const byDepth = roster.toSorted((a, b) => b.depth - a.depth);
		assert.equal(ids(byDepth).at(-1), "扎实", "只比时长与近因时恰好排反");
	});

	test("同档里有没有分数的旧结论，段以什么先后取回来，分数与名单先后都不变", () => {
		const facts = [
			fact({ personId: "甲", id: 9_401, verdict: "fit" }),
			fit("甲", 75, { id: 9_402 }),
			borderline("乙", 70, { id: 9_403 }),
			fit("丙", 80, { id: 9_404 }),
		];
		for (const list of [facts, facts.toReversed()])
			assert.deepEqual(
				run(list, judged("must")).roster.map((r) => [r.personId, r.score]),
				[
					["丙", 80],
					["甲", 75],
					["乙", 70],
				],
			);
	});

	test("先看结论再看分数，时长与近因只排同分的人，最后按编号", () => {
		const facts = [
			borderline("边界高", 70, { months: 240 }),
			fit("短", 95, { months: 1, endDate: yearsAgo(20) }),
			fit("长", 90, { months: 240 }),
			fit("同分久", 80, { months: 60 }),
			fit("同分短", 80, { months: 6 }),
			borderline("边界低", 5, { months: 240 }),
			fit("平B", 75),
			fit("平A", 75),
		];
		const { roster } = run(facts, judged("must"));
		assert.deepEqual(ids(roster), [
			"短",
			"长",
			"同分久",
			"同分短",
			"平A",
			"平B",
			"边界高",
			"边界低",
		]);
		assert.deepEqual(
			ids(run([...facts].reverse(), judged("must")).roster),
			ids(roster),
		);
	});

	test("匹配分取最高的一段，整张名单从上到下分数只降不升", () => {
		const facts = Array.from({ length: 60 }, (_, i) => {
			const personId = String(i).padStart(2, "0");
			const months = 1 + ((i * 53) % 200);
			return i % 2
				? fit(personId, 75 + 5 * (i % 6), { months })
				: borderline(personId, 5 + 5 * (i % 14), { months });
		});
		const { roster } = run(
			[...facts, borderline("01", 70), unfit("03")],
			judged("must"),
		);
		assert.equal(roster.length, 60);
		for (const [i, row] of roster.entries()) {
			const next = roster[i + 1];
			if (!next) break;
			assert.ok((row.score ?? 0) >= (next.score ?? 0));
			assert.ok(row.tier >= next.tier);
		}
		assert.equal(roster.find((r) => r.personId === "01")?.score, 80);
	});

	test("多条必须项取最低的一条；加分项只在同分时排先后，判不符不减分", () => {
		const list = judged("must", "must", "boost");
		const person = (id: string, a: number, b: number) => [
			fit(id, a),
			fit(id, b, { claim: 1 }),
		];
		const { roster } = run(
			[
				...person("A", 100, 75),
				...person("B", 80, 80),
				...person("C", 85, 80),
				...person("D", 80, 90),
				fit("C", 100, { claim: 2 }),
				unfit("D", { claim: 2 }),
			],
			list,
		);
		assert.deepEqual(
			roster.map((r) => [r.personId, r.score]),
			[
				["C", 80],
				["B", 80],
				["D", 80],
				["A", 75],
			],
		);
		assert.equal(roster[1]?.depth, roster[2]?.depth);
	});

	test("没有必须项时取加分项里最高的一条", () => {
		const { roster } = run(
			[
				fit("A", 80),
				borderline("B", 60),
				fit("B", 95, { claim: 1 }),
				unfit("C"),
			],
			judged("boost", "boost"),
		);
		assert.deepEqual(
			roster.map((r) => [r.personId, r.score]),
			[
				["B", 95],
				["A", 80],
				["C", null],
			],
		);
	});

	test("不符的段不计入时长与近因，也不进依据；去掉它们不够累计时长的人不符，但仍是候选人", () => {
		const kept = {
			months: 24,
			endDate: yearsAgo(3),
		};
		const { roster } = run(
			[fit("A", 80, kept), unfit("A", { months: 96 }), fit("B", 80, kept)],
			judged("must"),
		);
		const [a, b] = roster;
		assert.equal(a?.depth, b?.depth);
		assert.deepEqual(a?.basis[0], { segments: 1, ...kept });
		const three = claim("词0", { minMonths: 36, criterion: "真的做过" });
		const long = run(
			[fit("C", 80, { months: 20 }), unfit("C", { months: 20 })],
			[three],
		);
		assert.equal(long.queue.length, 1);
		assert.deepEqual(ids(long.roster), []);
		assert.deepEqual(ids(long.excluded), ["C"]);
		// 依据报实际算数的那些段，看得出差多少。
		assert.deepEqual(long.excluded[0]?.basis[0], {
			segments: 1,
			months: 20,
			endDate: null,
		});
		const excluded = run([unfit("D"), unfit("D")], judged("must")).excluded[0];
		assert.deepEqual(excluded?.basis[0], {
			segments: 2,
			months: 48,
			endDate: null,
		});
	});

	test("分数先于结论：只有排除项拿不准的人仍按必须项的分数排，不沉到低分后面", () => {
		const facts = [fit("满分", 100), fit("次之", 90), borderline("边界", 70)];
		const { roster } = runVetoed(facts, { 满分: ["borderline"] });
		assert.deepEqual(
			roster.map((r) => [r.personId, r.score, r.tier]),
			[
				["满分", 100, 1],
				["次之", 90, 2],
				["边界", 70, 1],
			],
		);
		const same = runVetoed([fit("甲", 90, { months: 240 }), fit("乙", 90)], {
			甲: ["borderline"],
		});
		assert.deepEqual(ids(same.roster), ["乙", "甲"], "同分时没有疑点的在前");
	});

	test("只有排除项与加分项时没有匹配分：确认没踩的在拿不准的前面，不拿加分项的分数充数", () => {
		const facts = [borderline("A", 5), fit("B", 95), fact({ personId: "C" })];
		const { roster, reading } = runVetoed(
			facts,
			{ B: ["borderline"] },
			judged("boost"),
		);
		assert.deepEqual(
			roster.map((r) => [r.personId, r.score, r.tier]),
			[
				["A", null, 2],
				["C", null, 2],
				["B", null, 1],
			],
		);
		assert.equal(reading.unread, 0);
		assert.equal(reading.remaining, 1);
	});

	test("四种条件组合里，整张名单的分数都从高到低，没有分数的在最后", () => {
		const shapes: [string, Claim[], boolean][] = [
			["只有必须项", judged("must", "must"), false],
			["必须项与排除项", judged("must"), true],
			["排除项与加分项", judged("boost"), true],
			["只有加分项", judged("boost", "boost"), false],
		];
		const outcomes = [null, "unfit", "borderline", "fit"] as const;
		for (const [name, list, vetoed] of shapes) {
			const facts = Array.from({ length: 64 }, (_, i) =>
				list.map((_, at) => {
					const verdict = outcomes[Math.floor(i / 4 ** at) % 4] ?? null;
					const matchScore =
						verdict === "fit"
							? 75 + 5 * (i % 6)
							: verdict === "borderline"
								? 5 + 5 * (i % 14)
								: null;
					return fact({
						personId: String(i).padStart(2, "0"),
						claim: at,
						months: 1 + ((i * 53) % 200),
						verdict,
						matchScore,
					});
				}),
			).flat();
			const hits = Object.fromEntries(
				facts.map((f, i) => [
					f.personId,
					[outcomes[Math.floor(i / 4) % 4] ?? null],
				]),
			);
			const { roster } = vetoed
				? runVetoed(facts, hits, list)
				: run(facts, list);
			assert.ok(roster.length > 5, name);
			for (const [i, row] of roster.entries()) {
				const next = roster[i + 1];
				if (next)
					assert.ok((row.score ?? -1) >= (next.score ?? -1), `${name} ${i}`);
				if (row.score !== null && row.status !== "pending" && !vetoed)
					assert.equal(row.status === "fit", row.score >= 75, name);
			}
		}
	});

	test("累计时长要凑够：高分段不够长时分数落到凑够为止的那一段", () => {
		const three = claim("词0", { minMonths: 36, criterion: "真的做过" });
		const pool = run(
			[
				fit("凑够", 95, { months: 20 }),
				borderline("凑够", 60, { months: 20 }),
				fit("够长", 95, { months: 40 }),
				borderline("够长", 60, { months: 20 }),
				fit("不够", 95, { months: 20 }),
				unfit("不够", { months: 20 }),
				unfit("没指望", { months: 20 }),
				fact({ personId: "没指望", months: 20 }),
				fit("等结果", 95, { months: 20 }),
				fact({ personId: "等结果", months: 20 }),
				fit("命中就不够", 95, { months: 20 }),
			],
			[three],
		);
		assert.deepEqual(
			pool.roster.map((r) => [r.personId, r.score]),
			[
				["够长", 95],
				["凑够", 60],
			],
		);
		assert.deepEqual(ids(pool.excluded).sort(), ["不够", "没指望"].sort());
		assert.equal(pool.queue.length, 5, "命中段合起来就不够长的人不是候选人");
		assert.equal(pool.reading.unread, 1);
		assert.equal(pool.reading.remaining, 1);
	});

	test("加分项去掉不符的段后不够时长，既不给分也不抬高名次", () => {
		const list = [
			claims("must")[0] as Claim,
			claim("词1", { mode: "boost", minMonths: 36, criterion: "真的做过" }),
		];
		const { roster } = run(
			[
				fact({ personId: "A" }),
				fact({ personId: "B" }),
				fit("B", 95, { claim: 1, months: 20 }),
				unfit("B", { claim: 1, months: 20 }),
			],
			list,
		);
		assert.deepEqual(ids(roster), ["A", "B"]);
		assert.equal(roster[0]?.depth, roster[1]?.depth);
		assert.deepEqual(roster[1]?.met, [true, false]);
	});

	test("累计时长不够的加分项视同没有命中：不给分，也不要求再读", () => {
		const boost = claim("词0", {
			minMonths: 36,
			mode: "boost",
			criterion: "真的做过",
		});
		const pool = run([fact({ personId: "A", months: 12 })], [boost]);
		assert.equal(pool.roster[0]?.score, null);
		assert.equal(pool.reading.frontierUnread, 0);
	});
});

test("同一人名下的证据按结论、分数、命中强度排，未核验的排在不符之前", () => {
	const facts = [
		unfit("A", { id: 1, months: 240 }),
		fact({ id: 2, personId: "A" }),
		borderline("A", 70, { id: 3 }),
		fit("A", 75, { id: 4, route: "description" }),
		fit("A", 90, { id: 5, months: 1 }),
	];
	const shown = pageEvidence(facts, judged("must"), {}, new Set(["A"]));
	assert.deepEqual(
		shown.get("A")?.map((f) => f.id),
		[5, 4, 3, 2, 1],
	);
});
