import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import type { KeywordField } from "#/kernel/search/keywords";
import { account, ORG, seed, seedCompanies, setup } from "./fixture";
import { listing } from "./listing";

const teardown = await setup();
after(teardown);

const { searchAs, suggest } = listing(
	await import("#/capabilities/search/search"),
);
const { conditionsOfKeywords, NO_KEYWORDS } = await import(
	"#/kernel/search/keywords"
);

const LONG_NAME = `冷链${"仓".repeat(23)}`;
const LONG_WRITING = `冷链${"配".repeat(23)}`;
const DELIVERY = `${ORG}>合成外卖事业部`;

before(async () => {
	const { db } = await import("#/platform/db");
	const { term } = await import("#/platform/db/schema");
	await seed([
		{
			personId: "S001",
			name: "甲",
			school: "东海大学",
			segments: [
				{
					kind: "external",
					months: 12,
					company: "星河科技",
					extracted: { skills: ["推荐系统", "推荐周会"] },
				},
			],
		},
		{
			personId: "S002",
			name: "乙",
			school: "东海大学",
			segments: [
				{ kind: "external", months: 12, company: "星河科技" },
				{ kind: "internal", months: 6, department: "银河星河事业部" },
			],
		},
		{
			personId: "S003",
			name: "丙",
			school: "南山理工学院",
			segments: [
				{
					kind: "external",
					months: 12,
					company: "银河星河事业部",
					extracted: { skills: ["个性化推荐"] },
				},
			],
		},
		...["算法组", "定价组"].map((team, i) => ({
			personId: `D${i}`,
			name: `丁${i}`,
			segments: [
				{
					months: 12,
					department: team,
					departmentPath: `${DELIVERY}>${team}`,
				},
			],
		})),
		{
			personId: "W1",
			name: "戊",
			segments: [
				{
					kind: "external" as const,
					months: 12,
					company: "合成青禾网络",
					extracted: { skills: ["外卖调度"] },
				},
			],
		},
		{
			personId: "W2",
			name: "己",
			segments: [
				{ kind: "external" as const, months: 12, company: "外卖" },
				{ kind: "external" as const, months: 12, company: "合成青禾网络" },
			],
		},
		{
			personId: "L1",
			name: "庚",
			segments: [
				{
					kind: "external" as const,
					months: 12,
					company: "合成白鹭网络",
					extracted: { skills: ["冷链仓配", LONG_WRITING] },
				},
				{ kind: "external" as const, months: 12, company: "超长".repeat(50) },
			],
		},
	]);
	await seedCompanies({ 本地生活: null, 外卖: "本地生活", 外卖代运营: null }, [
		{ name: "合成青禾网络", mainIndustries: ["外卖", "本地生活"] },
	]);
	const reviewedAt = new Date();
	await db.insert(term).values([
		{ word: LONG_NAME, canonical: LONG_NAME, reviewedAt },
		{ word: "冷链仓配", canonical: LONG_NAME, reviewedAt },
		{ word: "冷链", canonical: "冷链", reviewedAt },
		{ word: LONG_WRITING, canonical: "冷链", reviewedAt },
		{ word: "推荐系统", canonical: "推荐系统", reviewedAt },
		{ word: "个性化推荐", canonical: "推荐系统", reviewedAt },
		{ word: "推荐广告", canonical: "推荐广告", reviewedAt },
		{ word: "推荐周会", canonical: "推荐周会", excluded: true, reviewedAt },
	]);
});

const given = async (field: KeywordField, q: string) =>
	(await suggest("all", field, q)).map(({ field, value, people }) => [
		field,
		value,
		people,
	]);

describe("关键词候选", () => {
	test("做过什么给标准词，写法也认，不带人数；没人写过的不给", async () => {
		assert.deepEqual(await given("what", "个性化"), [
			["what", "推荐系统", null],
		]);
		assert.deepEqual(await given("what", "推荐"), [["what", "推荐系统", null]]);
	});

	test("判成不是能力的词不给", async () => {
		assert.deepEqual(await given("what", "周会"), []);
	});

	test("标准词太长、选了也加不进去的不给；写法太长但标准词合适的照给标准词", async () => {
		assert.deepEqual(await given("what", "冷链"), [["what", "冷链", null]]);
	});

	test("公司只给外部的公司名，部门只给公司内的部门名；开头是这几个字的排前面，再按人数，不写人数", async () => {
		assert.deepEqual(await given("company", "星河"), [
			["company", "星河科技", null],
			["company", "银河星河事业部", null],
		]);
		assert.deepEqual(await given("department", "星河"), [
			["department", "银河星河事业部", null],
		]);
		assert.deepEqual(
			await given("company", "合成"),
			[
				["company", "合成青禾网络", null],
				["company", "合成白鹭网络", null],
			],
			"人多的在前",
		);
	});

	test("名称长到存不成条件的不给", async () => {
		assert.deepEqual(await given("company", "超长"), []);
	});

	test("上级部门也给得出来，按它搜得到下面各级的人", async () => {
		assert.deepEqual(await given("department", "外卖"), [
			["department", "合成外卖事业部", null],
		]);
		const conditions = conditionsOfKeywords({
			...NO_KEYWORDS,
			department: ["合成外卖事业部"],
		});
		const { total } = await searchAs(await account("hr.all", [ORG]), {
			conditions,
		});
		assert.equal(total, 2);
	});

	test("行业按人才库里有人待过的主营行业给，上级行业含它的细分；没人的行业不给", async () => {
		assert.deepEqual(await given("industry", "外卖"), [
			["industry", "外卖", 2],
		]);
		assert.deepEqual(await given("industry", "生活"), [
			["industry", "本地生活", 2],
		]);
		assert.deepEqual(await given("industry", "星河"), []);
	});

	test("写经历词时顺带给出同名的行业、部门与公司，各自说明是哪一类，同名的不互相顶掉", async () => {
		assert.deepEqual(await given("what", "外卖"), [
			["what", "外卖调度", null],
			["industry", "外卖", 2],
			["department", "合成外卖事业部", null],
			["company", "外卖", null],
		]);
	});

	test("学校取自人员表", async () => {
		assert.deepEqual(await given("school", "大学"), [
			["school", "东海大学", null],
		]);
		assert.deepEqual(await given("school", "  "), []);
	});

	test("通配符按字面匹配", async () => {
		for (const field of ["company", "industry", "department"] as const)
			assert.deepEqual(await given(field, "%"), []);
	});
});
