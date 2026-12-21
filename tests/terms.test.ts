import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { seed, setup } from "./fixture";

const teardown = await setup();
after(teardown);

const { describeTerm, listTerms } = await import("#/capabilities/corpus/terms");

describe("标签页", () => {
	before(async () => {
		const { db } = await import("#/platform/db");
		const { term } = await import("#/platform/db/schema");
		await seed([
			{
				personId: "U001",
				name: "甲",
				segments: [
					{
						kind: "external",
						months: 12,
						extracted: { skills: ["推荐系统", "Python", "周报"] },
					},
				],
			},
			{
				personId: "U003",
				name: "丙",
				segments: [
					{
						kind: "external",
						months: 12,
						extracted: { skills: ["电商推荐系统"] },
					},
					{ kind: "external", months: 6, extracted: { skills: ["Spark"] } },
					{ kind: "external", months: 6, extracted: { skills: ["Flink"] } },
				],
			},
			{
				personId: "U002",
				name: "乙",
				segments: [
					{ kind: "external", months: 12, extracted: { skills: ["推荐系统"] } },
					{ kind: "external", months: 6, extracted: { skills: ["推荐系统"] } },
				],
			},
			{
				personId: "U004",
				name: "丁",
				segments: [
					{
						kind: "external",
						months: 12,
						extracted: { skills: ["个性化推荐"] },
					},
				],
			},
		]);
		const today = new Date();
		const lastWeek = new Date(today.getTime() - 7 * 86_400_000);
		await db.insert(term).values([
			{ word: "推荐系统", canonical: "推荐系统", reviewedAt: today },
			{
				word: "电商推荐系统",
				canonical: "电商推荐系统",
				parent: "推荐系统",
				reviewedAt: today,
			},
			{
				word: "个性化推荐",
				canonical: "推荐系统",
				reviewedAt: lastWeek,
			},
			{ word: "Python", canonical: "Python", reviewedAt: lastWeek },
			{ word: "Hadoop", canonical: "Hadoop", reviewedAt: lastWeek },
			{ word: "推荐算法", canonical: "推荐系统", reviewedAt: today },
			{ word: "推荐引擎", canonical: "推荐系统", reviewedAt: lastWeek },
			{ word: "日报", canonical: "日报", excluded: true, reviewedAt: today },
			{ word: "周报", canonical: "周报", excluded: true, reviewedAt: today },
			{ word: "大数据", canonical: "大数据" },
			{
				word: "Spark",
				canonical: "Spark",
				parent: "大数据",
				reviewedAt: today,
			},
		]);
	});

	test("按标准词收拢，别名按字排，人多的在前，人数按人不按段、连同别名和下面的词；只列此刻有人写的", async () => {
		const table = await listTerms("all", "", 1, false);
		assert.deepEqual(table.rows, [
			{
				canonical: "推荐系统",
				parent: null,
				aliases: ["个性化推荐"],
				people: 4,
				pending: false,
			},
			{
				canonical: "Flink",
				parent: null,
				aliases: [],
				people: 1,
				pending: false,
			},
			{
				canonical: "Python",
				parent: null,
				aliases: [],
				people: 1,
				pending: false,
			},
			{
				canonical: "Spark",
				parent: "大数据",
				aliases: [],
				people: 1,
				pending: false,
			},
			{
				canonical: "大数据",
				parent: null,
				aliases: [],
				people: 1,
				pending: false,
			},
			{
				canonical: "电商推荐系统",
				parent: "推荐系统",
				aliases: [],
				people: 1,
				pending: false,
			},
		]);
		assert.equal(table.total, 6);
		assert.equal(table.pages, 1);
	});

	test("找词认标准词、并进去的写法和它属于的那个更宽的词", async () => {
		const byCanonical = await listTerms("all", "Python", 1, false);
		assert.deepEqual(
			byCanonical.rows.map((row) => row.canonical),
			["Python"],
		);
		const byAlias = await listTerms("all", "个性化推荐", 1, false);
		assert.deepEqual(
			byAlias.rows.map((row) => row.canonical),
			["推荐系统"],
		);
		const byParent = await listTerms("all", "推荐系统", 1, false);
		assert.deepEqual(
			byParent.rows.map((row) => row.canonical),
			["推荐系统", "电商推荐系统"],
		);
		assert.deepEqual((await listTerms("all", "推荐引擎", 1, false)).rows, []);
		assert.deepEqual((await listTerms("all", "Hadoop", 1, false)).rows, []);
		const none = await listTerms("all", "没有这个词", 1, false);
		assert.deepEqual(none.rows, []);
		assert.equal(none.total, 0);
		assert.equal(none.pages, 1);
	});

	test("判成不是能力的词不在标签那张表里，单独一张表，详情写明它不是能力", async () => {
		const found = await listTerms("all", "周报", 1, false);
		assert.deepEqual(found.rows, []);
		assert.equal(found.total, 0);
		const excluded = await listTerms("all", "", 1, true);
		assert.deepEqual(
			excluded.rows.map((row) => row.canonical),
			["周报"],
		);
		assert.equal((await describeTerm("all", "周报"))?.excluded, true);
		assert.equal((await describeTerm("all", "推荐系统"))?.excluded, false);
		assert.equal(await describeTerm("all", "没有这个词"), null);
	});

	test("详情从并进去的写法认回标准词，细分和更宽的词各带人数；没人写的词没有详情", async () => {
		const detail = await describeTerm("all", "推荐算法");
		assert.equal(detail?.canonical, "推荐系统");
		assert.deepEqual(detail?.aliases, ["个性化推荐"]);
		assert.deepEqual(detail?.children, [
			{ canonical: "电商推荐系统", people: 1 },
		]);
		assert.deepEqual((await describeTerm("all", "Spark"))?.parent, {
			canonical: "大数据",
			people: 1,
		});
		assert.equal(await describeTerm("all", "Hadoop"), null);
		assert.equal(
			(await describeTerm("all", "推荐引擎"))?.canonical,
			"推荐系统",
		);
	});

	test("一项里有词在队列里等着判时是等待判定", async () => {
		const { pool } = await import("#/platform/db");
		const pendingRows = async () =>
			Object.fromEntries(
				(await listTerms("all", "", 1, false)).rows.map((row) => [
					row.canonical,
					row.pending,
				]),
			);
		assert.equal((await describeTerm("all", "推荐系统"))?.pending, false);
		await pool.query(
			`insert into review_word (fn_version, word, people, writers, near)
			 values ('review-v0:old', '个性化推荐', 1, 1, '[]'::jsonb),
			        ('review-v0:old', 'Flink', 1, 1, '[]'::jsonb)`,
		);
		assert.equal((await describeTerm("all", "推荐系统"))?.pending, true);
		assert.equal((await describeTerm("all", "Flink"))?.pending, true);
		assert.deepEqual(await pendingRows(), {
			推荐系统: true,
			Flink: true,
			Python: false,
			电商推荐系统: false,
			Spark: false,
			大数据: false,
		});
	});
});
