import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { PatternFinding } from "#/capabilities/search/trace";
import {
	account,
	agentOn,
	fitsWhere,
	judged,
	openSearch,
	seed,
	setup,
} from "./fixture";

process.env.LLM_READ_MAX = "8";
const teardown = await setup();
after(teardown);

const { db, pool } = await import("#/platform/db");
const { execute, probe } = await import("#/capabilities/search/execute");
const { findPhrases } = await import("#/capabilities/search/search");
const { reader } = await import("#/capabilities/search/reading");
const { createTurn } = await import("#/capabilities/search/turn-store");
const { emptySpec } = await import("#/capabilities/search/spec");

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

test("同为必须条件时，短语命中先于原文补召回送审", async () => {
	const root = await openSearch();
	const condition = judged("项目上线", ["运营", "管理", rare], "参与 SAP 上线");
	const query = { conditions: [condition] };
	const pending = await probe(query, root);
	const ids = (
		await pool.query<{ id: number; person_id: string }>(
			"select id,person_id from experience where person_id=any($1)",
			[["primary", "raw"]],
		)
	).rows;
	const person = new Map(ids.map(({ id, person_id }) => [id, person_id]));
	assert.deepEqual(
		pending.unconfirmed.map((u) => [person.get(u.experienceId), u.fallback]),
		[
			["primary", false],
			["raw", true],
		],
	);

	const { call, seen } = await agentOn(
		root,
		[],
		fitsWhere((value) => value.includes(rare)),
	);
	const { id: _id, ...draft } = condition;
	await call("read", { conditions: [draft] });
	assert.equal(seen.length, 2);
	assert.ok(seen[1]?.segments[0]?.text.includes(marker));
	const listed = await execute(query, root);
	assert.equal(listed.order, "evidence");
	assert.deepEqual(listed.results.map((r) => r.person.personId).sort(), [
		"primary",
		"raw",
	]);
	assert.equal(
		listed.results.find((r) => r.person.personId === "raw")?.evidence[0]?.route,
		"description",
	);
});

test("必须条件的原文补召回先于加分条件的短语命中送审", async () => {
	const root = await openSearch();
	const must = judged("项目上线", [rare], "参与 SAP 上线");
	const boost = judged("运营经验", ["运营管理"], "从事运营管理", {
		mode: "boost",
	});
	const query = { conditions: [boost, must] };
	const pending = await probe(query, root);
	assert.deepEqual(
		pending.unconfirmed.map(({ condition, fallback }) => [
			condition.id,
			fallback,
		]),
		[
			[must.id, true],
			[must.id, true],
		],
	);

	const labels: string[] = [];
	const reading = reader({
		rootTurnId: root,
		record: async (_step, persist) => {
			await persist?.(db);
		},
		judge: async (batch) => {
			labels.push(batch.label);
			return batch.segments.map(({ n }) => n);
		},
	});
	await reading.read(query);
	assert.deepEqual(labels, [must.label, boost.label]);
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
	const { turnId } = await createTurn(viewer, {
		kind: "spec",
		spec: emptySpec(),
	});
	const query = { conditions: [judged("项目上线", [rare], "参与 SAP 上线")] };
	const pending = await probe(query, turnId);
	assert.equal(pending.conditions[0]?.people, 1);
	assert.equal(pending.unconfirmed.length, 2);
	assert.ok(pending.unconfirmed.every((u) => u.fallback));
	assert.equal(
		(await findPhrases({ chain: turnId }, [rare]))[0]?.descriptionPeople,
		1,
	);
});

test("原文审核消耗独立配额，重复读取也给后续短语命中保留空间", async () => {
	const root = await openSearch();
	const reading = reader({
		rootTurnId: root,
		record: async (_step, persist) => {
			await persist?.(db);
		},
		judge: async (batch) => batch.segments.map(({ n }) => n),
	});
	const rawOnly = {
		conditions: [judged("训练优化", ["FlashAttention"], "做过训练优化")],
	};
	assert.deepEqual(await reading.read(rawOnly), {
		kind: "read",
		conditions: [{ label: "训练优化", read: 2, fits: 2 }],
		left: 5,
		room: 0,
	});
	assert.deepEqual(await reading.read(rawOnly), {
		kind: "read",
		conditions: [],
		left: 5,
		room: 0,
	});
	const both = {
		conditions: [
			judged("训练优化", ["FlashAttention", "模型训练"], "做过训练优化"),
		],
	};
	assert.deepEqual(await reading.read(both), {
		kind: "read",
		conditions: [{ label: "训练优化", read: 1, fits: 1 }],
		left: 4,
		room: 0,
	});
});
