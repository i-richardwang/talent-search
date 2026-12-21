import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { SearchFilters } from "#/capabilities/search/params";
import {
	type Fact,
	gapMonths,
	pageEvidence,
	rank,
} from "#/capabilities/search/rank";
import { BOOST_WEIGHT, ENGAGEMENT_FACTOR } from "#/capabilities/search/weights";
import { ALL_MODULES } from "#/kernel/modules";
import type { Claim } from "#/kernel/search/query";
import { compiledClaim } from "./conditions";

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
	modes.map((mode, i) => compiledClaim(`词${i}`, { mode }));

const run = (facts: Fact[], t = claims("must"), f: SearchFilters = {}) =>
	rank(facts, facts, t, f, NOW, ALL_MODULES);

const depthOf = (facts: Fact[], t?: Claim[], f?: SearchFilters) => {
	const { ranked } = run(facts, t, f);
	return ranked[0]?.depth ?? 0;
};

const orderOf = (facts: Fact[], t?: Claim[], f?: SearchFilters) =>
	run(facts, t, f).ranked.map((r) => r.personId);

const yearsAgo = (n: number) => `${NOW.getFullYear() - n}-01-01`;

describe("命中来源权重", () => {
	test("原文补查低于岗位和主导技能", () => {
		const role = depthOf([fact({ personId: "A", route: "role" })]);
		const skill = depthOf([
			fact({ personId: "A", route: "skill", engagement: "主导" }),
		]);
		const raw = depthOf([fact({ personId: "A", route: "description" })]);
		assert.equal(role, skill);
		assert.equal(role * 0.75, raw);
	});

	test("简历里做了很久的，排在一段早已离开的短任职记录前面", () => {
		assert.deepEqual(
			orderOf([
				fact({
					personId: "A",
					route: "role",
					months: 6,
					endDate: yearsAgo(10),
				}),
				fact({ personId: "B", route: "skill", months: 96 }),
			]),
			["B", "A"],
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
		const { ranked } = run([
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

test("同样投入、时长和近因时，百分制每相邻一分都能排开", () => {
	const facts = Array.from({ length: 100 }, (_, i) =>
		fact({ personId: String(i + 1).padStart(3, "0"), matchScore: i + 1 }),
	);
	const ranked = run(facts).ranked;
	assert.deepEqual(
		ranked.map((r) => r.personId),
		facts.map((f) => f.personId).reverse(),
	);
	assert.equal(new Set(ranked.map((r) => r.depth)).size, 100);
	const neutral = depthOf([fact({ personId: "旧" })]);
	assert.equal(ranked.at(-1)?.depth, neutral);
	assert.equal(ranked[0]?.depth, neutral * 1.5);
});

test("评分只调整合格主张的名次，缺少另一条必须经历或累计月数不足时仍然出局", () => {
	const must = claims("must", "must");
	const facts = [
		fact({ personId: "A", matchScore: 1 }),
		fact({ personId: "B", matchScore: 100 }),
		fact({ personId: "C", matchScore: 100 }),
		fact({ personId: "D", matchScore: 100, months: 1 }),
		...["A", "B", "D"].map((personId) => fact({ personId, claim: 1 })),
	];
	const requirements = must.map((c, i) =>
		i === 0 ? { ...c, minMonths: 12 } : c,
	);
	assert.deepEqual(orderOf(facts, requirements), ["B", "A"]);
	assert.deepEqual(
		orderOf(
			facts.map((f) => ({ ...f, matchScore: null })),
			requirements,
		),
		["A", "B"],
	);
	assert.deepEqual(
		orderOf([
			fact({ personId: "A", months: 96, matchScore: 1 }),
			fact({ personId: "B", months: 3, matchScore: 100 }),
		]),
		["A", "B"],
	);
});

describe("同一段", () => {
	test("同一段有几条说法命中时月份和段数都只算一次", () => {
		const both = run([
			fact({ personId: "A", id: 7 }),
			fact({ personId: "A", id: 7, route: "skill", engagement: "主导" }),
		]);
		const one = depthOf([fact({ personId: "A", id: 7 })]);
		assert.equal(both.ranked[0]?.depth, one);
		assert.deepEqual(both.ranked[0]?.basis[0], {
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
		const plain = run(facts).ranked;
		const { ranked } = rank(
			facts,
			facts,
			claims("must"),
			{},
			NOW,
			ALL_MODULES,
			[new Set(["B"]), new Set(["A", "B"])],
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
	const three: Claim = compiledClaim("词0", { minMonths: 36 });

	test("判的是累计：两段各二十个月的人过得了三年，一段二十个月的过不了", () => {
		const facts = [
			fact({ personId: "A", months: 20 }),
			fact({ personId: "A", months: 20 }),
			fact({ personId: "B", months: 20 }),
		];
		assert.deepEqual(
			run(facts, [three]).ranked.map((r) => r.personId),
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
		const { ranked } = run(facts, list);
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
		const { ranked } = run(facts);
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
		const { ranked } = run(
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
		const { ranked } = run([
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
		assert.deepEqual(mixed.ranked[0]?.basis[0], {
			months: 36,
			endDate: null,
			segments: 2,
		});

		const pure = run([
			fact({ personId: "A", kind: "external", months: 24 }),
			fact({ personId: "A", kind: "external", months: 12 }),
		]);
		assert.deepEqual(pure.ranked[0]?.basis, mixed.ranked[0]?.basis);
	});

	test("原文捞到的段同样进入累计时长和段数", () => {
		const { ranked } = run([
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
		const { ranked } = run(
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
			fact({ personId: "A", claim: 1, route: "description" }),
			fact({ personId: "B", claim: 0 }),
			fact({ personId: "B", claim: 1, route: "skill", engagement: "提到" }),
		];
		assert.deepEqual(orderOf(facts, two), ["A", "B"]);
		const { ranked } = run(facts, two);
		const a = ranked.find((r) => r.personId === "A");
		const b = ranked.find((r) => r.personId === "B");
		assert.ok(
			Math.abs(
				(b?.depth ?? 0) - ((a?.depth ?? 0) / 0.75) * ENGAGEMENT_FACTOR.提到,
			) < 1e-12,
		);
	});

	test("加分的主张不命中也留下，命中就往上抬", () => {
		const t = claims("must", "boost");
		const { ranked } = run(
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
		assert.equal(run(claimed, claims("must")).total, 1);
	});
});

describe("分面与名次是同一个计数方法", () => {
	const facts = [
		fact({ personId: "A", seqL1: "技术", seqL2: "算法", level: "P6" }),
		fact({ personId: "B", seqL1: "技术", seqL2: "算法", level: "P7" }),
		fact({ personId: "C", seqL1: "运营", seqL2: "渠道", level: "P7" }),
	];

	test("分面数的是这次检索里的人，加起来对得上总数", () => {
		const { facets, total } = run(facts);
		assert.equal(total, 3);
		assert.equal(facets.seq.find((s) => s.value.l2 === "算法")?.n, 2);
		assert.deepEqual(facets.level, [
			{ value: "P6", n: 1 },
			{ value: "P7", n: 2 },
		]);
	});

	test("算某一维时去掉这一维自己的筛选，否则选中之后就切不动了", () => {
		const { facets, total } = run(facts, claims("must"), {
			seq: [{ l1: "技术", l2: "算法" }],
		});
		assert.equal(total, 2, "结果是被筛过的");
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
		assert.equal(both.total, p6.total + p7.total);
	});

	test("维度之间是「与」：两维各选一项，人得同时满足", () => {
		const { total } = run(facts, claims("must"), {
			level: ["P7"],
			seq: [{ l1: "技术", l2: "渠道" }],
		});
		assert.equal(total, 0, "没有人既是 P7 又在这条序列上");
	});

	test("跟人走的维度同样减少别的维度的计数", () => {
		const { facets, total } = run(facts, claims("must"), { level: ["P7"] });
		assert.equal(total, 2);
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
		const result = rank([], facts, [], {}, NOW, ALL_MODULES);
		assert.deepEqual(
			result.ranked.map((row) => row.personId),
			["A", "B"],
		);
		assert.equal(result.total, 2);
	});

	test("筛选要求同一经历段满足，分面仍去掉自己的维度", () => {
		const result = rank(
			[],
			facts,
			[],
			{
				seq: [{ l1: "技术", l2: "算法" }],
				kind: "external",
			},
			NOW,
			ALL_MODULES,
		);
		assert.deepEqual(
			result.ranked.map((row) => row.personId),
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
		const once = run(facts).ranked.map((r) => r.personId);
		const twice = run([...facts].reverse()).ranked.map((r) => r.personId);
		assert.deepEqual(once, ["A", "B", "C"]);
		assert.deepEqual(twice, once);
	});
});

describe("核验结论与名次", () => {
	const three: Claim = compiledClaim("词0", { minMonths: 36 });
	/** 抹掉结论后的同一批证据：名单上有谁、总数与分面都不该因结论而变。 */
	const unverified = (facts: Fact[]) =>
		facts.map((f) => ({ ...f, verdict: null, matchScore: null }));
	const sameRoster = (facts: Fact[], list: Claim[]) => {
		const judged = run(facts, list);
		const blank = run(unverified(facts), list);
		assert.equal(judged.total, blank.total);
		assert.deepEqual(judged.facets, blank.facets);
		assert.deepEqual(
			judged.ranked.map((r) => r.personId).sort(),
			blank.ranked.map((r) => r.personId).sort(),
		);
		return judged.ranked;
	};
	const rowOf = (ranked: ReturnType<typeof sameRoster>, personId: string) => {
		const row = ranked.find((r) => r.personId === personId);
		assert.ok(row);
		return row;
	};

	test("加分项的命中段全部核验为不符：一点不加，人还在名单上", () => {
		const facts = [
			fact({ personId: "A" }),
			fact({ personId: "A", claim: 1, verdict: "unfit" }),
			fact({ personId: "B" }),
			fact({ personId: "C" }),
			fact({ personId: "C", claim: 1, verdict: "fit", matchScore: 80 }),
		];
		const ranked = sameRoster(facts, claims("must", "boost"));
		assert.equal(rowOf(ranked, "A").depth, rowOf(ranked, "B").depth);
		assert.ok(rowOf(ranked, "C").depth > rowOf(ranked, "B").depth);
		assert.equal(rowOf(ranked, "A").rejected, false);
		assert.deepEqual(rowOf(ranked, "A").basis[1], {
			segments: 1,
			months: 24,
			endDate: null,
		});
	});

	test("必须项里核验为不符的段不计入打分的时长与近因；名单、总数与分面不随结论变化", () => {
		const fit = fact({
			personId: "A",
			months: 24,
			endDate: yearsAgo(3),
			verdict: "fit",
			matchScore: 80,
		});
		const ranked = sameRoster(
			[fit, fact({ personId: "A", months: 96, verdict: "unfit" })],
			claims("must"),
		);
		const row = rowOf(ranked, "A");
		assert.equal(row.depth, depthOf([fit]));
		assert.equal(row.rejected, false);
		assert.deepEqual(row.basis[0], {
			segments: 1,
			months: 24,
			endDate: yearsAgo(3),
		});
		// 不符的那段照样计入「够不够三年」：谁在名单上只看命中，不看结论。
		const short = [
			fact({ personId: "B", months: 20, verdict: "fit", matchScore: 80 }),
			fact({ personId: "B", months: 20, verdict: "unfit" }),
		];
		const kept = rowOf(sameRoster(short, [three]), "B");
		assert.equal(kept.basis[0]?.months, 20);
		assert.equal(kept.rejected, false);
	});

	test("必须项的命中段全部不符：沉到最后，不靠时长与近因抬分", () => {
		const facts = [
			fact({ personId: "A", months: 240, verdict: "unfit" }),
			fact({ personId: "A", months: 240, verdict: "unfit" }),
			fact({ personId: "B", months: 3, verdict: "borderline", matchScore: 1 }),
			fact({ personId: "C", months: 3, endDate: yearsAgo(30) }),
		];
		const ranked = sameRoster(facts, claims("must"));
		assert.deepEqual(
			ranked.map((r) => [r.personId, r.rejected]),
			[
				["B", false],
				["C", false],
				["A", true],
			],
		);
		assert.equal(rowOf(ranked, "A").depth, 0);
		assert.deepEqual(rowOf(ranked, "A").basis[0], {
			segments: 2,
			months: 480,
			endDate: null,
		});
	});

	test("还有段没核验时不沉底：只按没被判不符的段打分", () => {
		const pending = fact({ personId: "A", months: 12 });
		const ranked = sameRoster(
			[pending, fact({ personId: "A", months: 96, verdict: "unfit" })],
			claims("must"),
		);
		assert.equal(rowOf(ranked, "A").rejected, false);
		assert.equal(rowOf(ranked, "A").depth, depthOf([pending]));
	});

	test("边界结论按分数连续折算：高分在前，没给分取中间值，始终低于符合", () => {
		const borderline = (personId: string, matchScore: number | null) =>
			fact({ personId, verdict: "borderline", matchScore });
		assert.deepEqual(
			orderOf([
				borderline("B10", 10),
				borderline("B74", 74),
				fact({ personId: "F01", verdict: "fit", matchScore: 1 }),
				borderline("B40", 40),
				borderline("B00", null),
				borderline("B100", 100),
			]),
			["F01", "B100", "B74", "B00", "B40", "B10"],
		);
		const depths = Array.from({ length: 100 }, (_, i) =>
			depthOf([borderline("A", i + 1)]),
		);
		assert.ok(depths.every((d, i) => i === 0 || d > (depths[i - 1] ?? 0)));
	});

	test("确认踩中排除项与必须项全部不符一样沉底，名次仍按各自的证据排", () => {
		const facts = [
			fact({ personId: "A", months: 96 }),
			fact({ personId: "B", months: 12 }),
			fact({ personId: "C", months: 96, verdict: "unfit" }),
		];
		const ranked = rank(
			facts,
			facts,
			claims("must"),
			{},
			NOW,
			ALL_MODULES,
			[],
			new Set(["A"]),
		).ranked;
		assert.deepEqual(
			ranked.map((r) => [r.personId, r.rejected]),
			[
				["B", false],
				["A", true],
				["C", true],
			],
		);
		assert.equal(
			ranked[1]?.depth,
			depthOf([fact({ personId: "A", months: 96 })]),
		);
	});
});
