import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { SQL } from "drizzle-orm";
import { UI_ORIGIN } from "#/kernel/audit";
import type { PatternFinding } from "#/kernel/search/trace";
import { RESULT_MAX } from "#/kernel/search/weights";
import { account, agentOn, judged, openSearch, seed, setup } from "./fixture";

const teardown = await setup();
after(teardown);

const { pool } = await import("#/platform/db");
const { execute, probe } = await import("#/capabilities/search/execute");
const { findPhrases } = await import("#/capabilities/search/search");
const { createTurn } = await import("#/capabilities/search/turn-store");

const rare = "SAP";
const marker = "合成原文隐私标记";
const sample = (
	personId: string,
	description: string,
	skills: string[] = [],
) => ({
	personId,
	name: `合成姓名-${personId}`,
	segments: [
		{
			kind: "external" as const,
			months: 12,
			title: "顾问",
			description,
			extracted: { skills },
		},
	],
});

before(async () => {
	await seed([
		sample("raw", `负责 ${rare} 上线。 ${marker}`),
		sample("primary", `参与 ${rare} 上线`, ["运营管理"]),
		{
			...sample("old", "未解析经历原文"),
			segments: [
				{ kind: "external", months: 12, description: "未解析经历原文" },
			],
		},
		sample("internal", rare),
		sample("gap", rare),
		{
			...sample("hidden", rare),
			org: "其余合成集团",
			segments: [
				...sample("hidden", rare).segments,
				...sample("hidden", `维护 ${rare}`).segments,
			],
		},
		...Array.from({ length: 300 }, (_, i) =>
			sample(`wide-${i}`, i < 60 ? "运营管理" : "运营支撑"),
		),
		...Array.from({ length: 7 }, (_, i) =>
			sample(`quota-${i}`, "FlashAttention 训练", i === 6 ? ["模型训练"] : []),
		),
	]);
	await pool.query(
		"update experience set kind='internal' where person_id='internal'",
	);
	await pool.query(
		"update experience set unemployed=true where person_id='gap'",
	);
});

test("同为必须条件时，短语命中排序优先于原文补召回", async () => {
	const root = await openSearch();
	const condition = judged("项目上线", ["运营", "管理", rare], "参与 SAP 上线");
	const query = { conditions: [condition] };
	const listed = await execute(query, root, {}, RESULT_MAX, "pool");
	assert.equal(listed.order, "evidence");
	assert.deepEqual(
		listed.results.map((r) => r.person.personId),
		["primary", "raw"],
	);
	assert.equal(
		listed.results.find((r) => r.person.personId === "raw")?.evidence[0]?.route,
		"description",
	);
});

test("关键词沿用原有说法和未解析原文，find 只返回可见原文的去重人数", async () => {
	const root = await openSearch();
	const keyword = (pattern: string) => ({
		conditions: [
			{
				...judged("项目上线", [pattern], "参与 SAP 上线"),
				seek: { patterns: [pattern] },
			},
		],
	});
	assert.equal((await execute(keyword(rare), root)).total, 0);
	assert.equal((await execute(keyword("未解析经历原文"), root)).total, 1);

	const { call, steps } = await agentOn(root);
	const [found] = await call<PatternFinding[]>("find", { patterns: [rare] });
	assert.deepEqual(found, {
		pattern: rare,
		phrases: 0,
		people: 0,
		descriptionPeople: 2,
		top: [],
		problem: null,
	});
	assert.equal((await findPhrases("all", [rare]))[0]?.descriptionPeople, 3);
	assert.deepEqual(
		steps.map(({ at: _at, ...step }) => step),
		[
			{
				tool: "find",
				found: [{ descriptionMatched: true, phrases: 0, top: [] }],
			},
		],
	);
});

test("小范围重复段按人计数，原文比例门槛保留少量命中", async () => {
	const viewer = await account("tiny-description-scope", ["其余合成集团"]);
	const query = { conditions: [judged("项目上线", [rare], "参与 SAP 上线")] };
	const { turnId } = await createTurn(
		viewer,
		{ kind: "spec", spec: query },
		UI_ORIGIN,
	);
	const pending = await probe(query, turnId);
	assert.equal(pending.conditions[0]?.people, 1);
	const out = await execute(query, turnId, {}, RESULT_MAX, "pool");
	assert.ok(out.order === "evidence");
	assert.equal(out.results[0]?.evidence.length, 2);
	assert.equal(
		(await findPhrases({ chain: turnId }, [rare]))[0]?.descriptionPeople,
		1,
	);
});

test("原文补查到的人全部算候选人，一个不少地等着核验", async () => {
	const query = {
		conditions: [judged("训练优化", ["FlashAttention"], "做过训练优化")],
	};
	const outcome = await execute(query, await openSearch());
	assert.ok(outcome.order === "evidence");
	assert.equal(outcome.unread, 7);
	assert.equal(outcome.frontierUnread, 7);
});

test("限定人员时先在这些人的段上匹配，只为真正命中的正则核对全库频次", async () => {
	const { descriptionMatches } = await import("#/capabilities/search/phrases");
	const { withCorpusSnapshot } = await import("#/platform/db/snapshot");
	const { PgDialect } = await import("drizzle-orm/pg-core");
	const dialect = new PgDialect();
	await withCorpusSnapshot("all", async (store) => {
		const scanned: unknown[] = [];
		const spied = new Proxy(store, {
			get(target, key, receiver) {
				if (key !== "execute") return Reflect.get(target, key, receiver);
				return (query: SQL) => {
					const { sql: text, params } = dialect.sqlToQuery(query);
					if (/description ~\*/.test(text) && !/person_id = any/.test(text))
						scanned.push(params[0]);
					return target.execute(query);
				};
			},
		});
		const everywhere = await descriptionMatches(store, [rare]);
		const idsOf = async (personId: string) =>
			(
				await pool.query<{ id: number }>(
					"select id from experience where person_id=$1",
					[personId],
				)
			).rows.map((r) => r.id);

		const missed = await descriptionMatches(
			spied,
			[rare, "FlashAttention"],
			["wide-0", "wide-1"],
		);
		assert.equal(missed.size, 0);
		assert.deepEqual(scanned, [], "这些人一段都没命中，不扫全表");

		const found = await descriptionMatches(
			spied,
			[rare, "FlashAttention", "运营"],
			["raw", "wide-0"],
		);
		assert.deepEqual(scanned, [rare, "运营"], "只核对命中的两个正则");
		assert.deepEqual([...found.keys()], [rare], "太常见的正则照旧不作数");
		assert.deepEqual(found.get(rare), await idsOf("raw"));
		assert.ok((everywhere.get(rare)?.length ?? 0) > 1);
		assert.ok(
			found.get(rare)?.every((id) => everywhere.get(rare)?.includes(id)),
		);
	});
});

test("核验只看被请求的人时，原文补召回的段与名单一致", async () => {
	const { loadVerificationPlan } = await import("#/capabilities/search/verify");
	const root = await openSearch();
	const spec = {
		conditions: [judged("项目上线", ["运营", "管理", rare], "参与 SAP 上线")],
	};
	await pool.query("update search_turn set spec=$2 where id=$1", [root, spec]);
	const plan = await loadVerificationPlan("synthetic-owner", root, {
		mode: "people",
		personIds: ["raw", "primary", "wide-0"],
	});
	assert.ok(plan?.ready);
	assert.deepEqual(
		plan.people.map((p) => [p.personId, p.claims[0]?.pending.length]).sort(),
		[
			["primary", 1],
			["raw", 1],
		],
		"wide-0 只命中太常见的词，不是候选人",
	);
	assert.match(
		plan.people.find((p) => p.personId === "raw")?.claims[0]?.pending[0]
			?.text ?? "",
		/简历原文：负责 SAP 上线/,
	);
});
