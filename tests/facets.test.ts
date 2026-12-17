import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import {
	type SearchFilters,
	sanitizeFilters,
} from "#/capabilities/search/params";
import { parseQuery } from "#/capabilities/search/query-syntax";
import {
	DIM_KEYS,
	type DimKey,
	type DimUnit,
	dimId,
	isMulti,
} from "#/kernel/dimensions";
import { ALL_MODULES } from "#/kernel/modules";
import { asConditions } from "./conditions";
import { seed, seedCompanies, setup } from "./fixture";

const teardown = await setup();
after(teardown);

const { search } = await import("#/capabilities/search/search");

const run = async (query: string, filters: SearchFilters = {}) => {
	const outcome = await search(
		{ conditions: parseQuery(query) },
		null,
		filters,
	);
	if (outcome.order === "person")
		throw new Error("要求查询得有经历主张，只有人的条件排不出名次");
	return outcome;
};

before(async () => {
	await seed([
		{
			personId: "F001",
			name: "分面甲",
			curLevel: "P6",
			recruitment: "校招",
			education: "本科",
			schoolTier: "985",
			overseasEducated: false,
			segments: [{ seqL1: "技术", seqL2: "算法", months: 36 }],
		},
		{
			personId: "F002",
			name: "分面乙",
			curLevel: "P7",
			recruitment: "社招",
			education: "硕士",
			schoolTier: "QS100",
			overseasEducated: true,
			segments: [{ seqL1: "技术", seqL2: "算法", months: 36 }],
		},
		{
			personId: "F003",
			name: "分面丙",
			curLevel: "P7",
			recruitment: "校招",
			education: "硕士",
			schoolTier: "985",
			segments: [{ seqL1: "运营", seqL2: "渠道", title: "算法", months: 36 }],
		},
		{
			personId: "F004",
			name: "分面丁",
			segments: [
				{
					kind: "external",
					seqL1: "技术",
					seqL2: "算法",
					title: "算法",
					months: 36,
					company: "分面外卖公司",
					companyTag: "头部互联网T1",
					extracted: { skills: ["推荐系统", "Python", "算法周会"] },
				},
			],
		},
		{
			personId: "F005",
			name: "分面戊",
			segments: [
				{
					kind: "external",
					title: "算法",
					months: 12,
					company: "分面零售公司",
					extracted: { skills: ["电商推荐系统"] },
				},
			],
		},
		{
			personId: "U001",
			name: "公司档没标过",
			segments: [
				{
					kind: "external",
					title: "算法",
					months: 12,
					companyTag: "未知",
					extracted: { skills: ["推荐算法"] },
				},
			],
		},
	]);
	await seedCompanies(
		{ "消费/零售": null, 外卖: "消费/零售", 零售连锁: "消费/零售", 物流: null },
		[
			{
				name: "分面外卖公司",
				industries: ["外卖", "消费/零售", "物流"],
				mainIndustries: ["外卖", "消费/零售"],
			},
			{
				name: "分面零售公司",
				industries: ["消费/零售", "零售连锁"],
				mainIndustries: ["消费/零售", "零售连锁"],
			},
		],
	);
	const { db } = await import("#/platform/db");
	const { term } = await import("#/platform/db/schema");
	const reviewedAt = new Date();
	await db.insert(term).values([
		{ word: "推荐系统", canonical: "推荐系统", reviewedAt },
		{ word: "推荐算法", canonical: "推荐系统", reviewedAt },
		{
			word: "电商推荐系统",
			canonical: "电商推荐系统",
			parent: "推荐系统",
			reviewedAt,
		},
		{ word: "算法周会", canonical: "算法周会", excluded: true, reviewedAt },
	]);
});

describe("候选与计数", () => {
	const seqOf = (facets: Awaited<ReturnType<typeof search>>["facets"]) =>
		new Map(facets.seq.map((s) => [`${s.value.l1}/${s.value.l2}`, s.n]));

	test("能力词一段多个值：每个词各成候选，按人数而不是按边数", async () => {
		const { facets } = await run("算法");
		const skills = new Map(facets.skill.map((s) => [s.value, s.n]));
		assert.equal(skills.get("推荐系统"), 3);
		assert.equal(skills.get("Python"), 1);
		assert.equal(skills.get("推荐算法"), undefined);
	});

	test("判成不是能力的词不是能力词那一维的取值", async () => {
		const { facets } = await run("算法");
		assert.equal(
			facets.skill.some((s) => s.value === "算法周会"),
			false,
		);
	});

	test("宽的词把写了细的词的人也数进去，细的词只有写了它的人", async () => {
		const { facets, results } = await run("算法", { skill: ["推荐系统"] });
		assert.deepEqual(results.map((r) => r.person.personId).sort(), [
			"F004",
			"F005",
			"U001",
		]);
		const skills = new Map(facets.skill.map((s) => [s.value, s.n]));
		assert.equal(skills.get("电商推荐系统"), 1);
		const narrow = await run("算法", { skill: ["电商推荐系统"] });
		assert.deepEqual(
			narrow.results.map((r) => r.person.personId),
			["F005"],
		);
	});

	test("数的是人，而且只数这一次检索里的人", async () => {
		const { facets } = await run("算法");
		assert.equal(seqOf(facets).get("技术/算法"), 3);
		assert.equal(seqOf(facets).get("运营/渠道"), 1);
	});

	test("计数方法和主检索一致：一个人要在这一项里凑齐全部条件才算数", async () => {
		const { facets } = await run("算法,渠道");
		assert.equal(seqOf(facets).get("运营/渠道"), 1);
		assert.equal(seqOf(facets).get("技术/算法"), undefined);
	});

	test("算某一维时要去掉这一维自己的筛选，否则选中之后就切不动了", async () => {
		const { facets, results } = await run("算法", {
			seq: [{ l1: "技术", l2: "算法" }],
		});
		assert.equal(results.length, 3, "结果是被筛过的");
		assert.equal(seqOf(facets).get("运营/渠道"), 1);
		assert.equal(seqOf(facets).get("技术/算法"), 3);
	});

	test("别的维度的筛选继续减少计数，但不让选项消失", async () => {
		const { facets } = await run("算法", { kind: "external" });
		assert.equal(seqOf(facets).get("技术/算法"), 1);
		assert.equal(seqOf(facets).get("运营/渠道"), 0);
	});

	test("和这次查询无关的值不进列表——分面比全站短靠的是这个", async () => {
		const { facets } = await run("算法");
		assert.ok(
			facets.seq.every((s) => s.n > 0),
			"没筛任何东西时不该出现计数为 0 的选项",
		);
		assert.ok(
			facets.companyTag.every((t) => t.value !== "" && t.value !== "未知"),
			"空档和未知档不是可点的筛选项",
		);
	});

	test("公司档与经历类型同样跟着查询走", async () => {
		const { facets } = await run("算法");
		assert.deepEqual(facets.companyTag, [{ value: "头部互联网T1", n: 1 }]);
		assert.equal(facets.kind.find((k) => k.value === "external")?.n, 3);
	});

	test("没有条件就没有候选，不拿全库的数字充数", async () => {
		const { facets } = await run("帮我找一下的人");
		assert.deepEqual(facets.seq, []);
		assert.deepEqual(facets.minMonths, []);
	});
});

describe("分面预告的数就是点下去会得到的数", () => {
	const QUERY = "算法/运营";

	const pick = <K extends DimKey>(key: K, value: DimUnit[K]): SearchFilters =>
		({ [key]: isMulti(key) ? [value] : value }) as SearchFilters;

	test("每一维的每一个值都对得上", async () => {
		const base = await run(QUERY);
		const checks = DIM_KEYS.flatMap((key) =>
			base.facets[key].map((row) => ({
				label: `${key} ${dimId(key, row.value)}`,
				n: row.n,
				filters: pick(key, row.value),
			})),
		);
		assert.ok(checks.length > 8, "夹具至少要给出几维可点的候选");
		for (const check of checks) {
			const { total } = await run(QUERY, check.filters);
			assert.equal(total, check.n, check.label);
		}
	});

	test("同一个条件下推给数据库还是在内存里筛，选出的是同一批人", async () => {
		const base = await run(QUERY);
		const covered = new Set<DimKey>();
		// 排除非关键词查询可表达的维度，以及语义为累计时长而非单段筛选的 minMonths
		const scopable = DIM_KEYS.filter(
			(key) =>
				key !== "talentType" &&
				key !== "touchIntent" &&
				key !== "touchRecency" &&
				key !== "seq" &&
				key !== "skill" &&
				key !== "industry" &&
				key !== "minMonths",
		);
		const [claim] = parseQuery(QUERY);
		if (claim?.about !== "experience")
			throw new Error("夹具的查询该是一条主张");
		for (const key of scopable)
			for (const row of base.facets[key]) {
				covered.add(key);
				const filtered = await run(QUERY, pick(key, row.value));
				const scoped = await search(
					{ conditions: asConditions(pick(key, row.value), claim) },
					null,
					{},
				);
				assert.deepEqual(
					scoped.results.map((r) => r.person.personId),
					filtered.results.map((r) => r.person.personId),
					`${key} ${dimId(key, row.value)}`,
				);
			}
		assert.deepEqual([...covered].sort(), [...scopable].sort());
	});

	test("行业按主营算，上级行业包含它下面的细分", async () => {
		const { facets } = await run(QUERY);
		assert.deepEqual(
			facets.industry.map((row) => [row.value, row.n]),
			[
				["消费/零售", 2],
				["零售连锁", 1],
				["外卖", 1],
			],
		);
		const { results } = await run(QUERY, { industry: ["消费/零售"] });
		assert.deepEqual(results.map((r) => r.person.personId).sort(), [
			"F004",
			"F005",
		]);
	});

	test("「未知」不是取值：候选里没有，清洗留不下，谓词也不认", async () => {
		const { facets } = await run(QUERY);
		assert.ok(
			facets.companyTag.every((row) => row.value !== "未知"),
			"没标过的段不该变出一个可点的公司档",
		);
		assert.deepEqual(
			sanitizeFilters({ companyTag: ["未知"] }, ALL_MODULES),
			{},
		);
		assert.deepEqual(
			sanitizeFilters({ companyTag: ["未知", "头部互联网T1"] }, ALL_MODULES),
			{
				companyTag: ["头部互联网T1"],
			},
		);
		assert.equal((await run(QUERY, { companyTag: ["未知"] })).total, 0);
	});

	test("已经筛着的时候，别的维度报的仍是「再勾上它会剩几人」", async () => {
		const picked: SearchFilters = { kind: "internal" };
		const base = await run(QUERY, picked);
		for (const row of base.facets.level) {
			const { total } = await run(QUERY, { ...picked, level: [row.value] });
			assert.equal(total, row.n, `level ${row.value}`);
		}
		for (const row of base.facets.kind) {
			const { total } = await run(QUERY, { ...picked, kind: row.value });
			assert.equal(total, row.n, `kind ${row.value}`);
		}
	});
});
