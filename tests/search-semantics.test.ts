import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import type { QueryCondition, SearchSpec } from "#/kernel/search/query";
import { RESULT_MAX } from "#/kernel/search/weights";
import { claim, experience, person } from "./conditions";
import { conclude, judged, openSearch, seed, setup } from "./fixture";
import { listing } from "./listing";

const teardown = await setup();
after(teardown);

const { db, pool } = await import("#/platform/db");
const { conclusion, phrase, scale, term } = await import(
	"#/platform/db/schema"
);
const { search: findRaw } = listing(
	await import("#/capabilities/search/search"),
);
const { execute } = listing(await import("#/capabilities/search/execute"));
const SEARCH = await openSearch();

async function resetSemanticsData() {
	await db.delete(conclusion);
	await db.delete(term);
	await pool.query("delete from person");
	await db.delete(phrase);
	await db.delete(scale);
}

describe("词表同义与上下位", () => {
	const search = (spec: SearchSpec) => findRaw(spec, SEARCH);
	const ids = (outcome: { results: { person: { personId: string } }[] }) =>
		outcome.results.map((r) => r.person.personId).sort();

	before(async () => {
		await resetSemanticsData();
		const personWithSkill = (personId: string, skill: string) => ({
			personId,
			name: `合成${personId}`,
			segments: [
				{
					kind: "external" as const,
					months: 24,
					extracted: { skills: [skill] },
				},
			],
		});
		await seed([
			personWithSkill("V1", "后端开发"),
			personWithSkill("V2", "服务端研发"),
			personWithSkill("V3", "爪哇编程"),
			personWithSkill("V4", "运营"),
			personWithSkill("V5", "抖音运营"),
		]);
		const reviewedAt = new Date();
		await db.insert(term).values([
			{ word: "后端开发", canonical: "后端开发", reviewedAt },
			{ word: "服务端研发", canonical: "后端开发", reviewedAt },
			{ word: "运营", canonical: "运营", reviewedAt },
		]);
		await db.insert(term).values([
			{
				word: "爪哇编程",
				canonical: "爪哇编程",
				parent: "后端开发",
				reviewedAt,
			},
			{ word: "抖音运营", canonical: "抖音运营", parent: "运营", reviewedAt },
		]);
	});

	after(resetSemanticsData);

	test("捞到一项的一种写法，整项的写法都算；属于它的细词不跟着带", async () => {
		assert.deepEqual(ids(await search({ conditions: [claim("服务端")] })), [
			"V1",
			"V2",
		]);
		assert.deepEqual(ids(await search({ conditions: [claim("后端开发")] })), [
			"V1",
			"V2",
		]);
		assert.deepEqual(ids(await search({ conditions: [claim("爪哇")] })), [
			"V3",
		]);
	});

	test("写了判据的条件同样带出整项的写法：同义写法上的经历也是要看的候选，各听各的结论", async () => {
		const criterion = "本人做后端开发";
		const backend = {
			conditions: [judged("后端", ["服务端"], criterion)],
		};
		const standing = async () => {
			const outcome = await execute(backend, SEARCH, {}, RESULT_MAX, "pool");
			if (outcome.order !== "evidence") throw new Error("该是按证据排的名单");
			return Object.fromEntries(
				outcome.results.map((r) => [r.person.personId, r.verification.status]),
			);
		};
		assert.deepEqual(await standing(), { V1: "pending", V2: "pending" });
		await conclude(SEARCH, criterion, true, ["V1"]);
		await conclude(SEARCH, criterion, false, ["V2"]);
		assert.deepEqual(await standing(), { V1: "fit", V2: "unfit" });
	});

	test("细词和它的上级都被捞到时都算命中", async () => {
		assert.deepEqual(ids(await search({ conditions: [claim("运营")] })), [
			"V4",
			"V5",
		]);
		const criterion = "本人做运营，哪一种都算";
		await conclude(SEARCH, criterion, true, ["V4", "V5"]);
		const outcome = await search({
			conditions: [judged("运营", ["运营$"], criterion)],
		});
		assert.deepEqual(
			ids(outcome),
			["V4", "V5"],
			"上级照它自己的结论算，不因为有更细的命中被挡掉",
		);
	});
});

describe("公司、部门与校名筛选", () => {
	const exclude = experience({ mode: "exclude", company: ["合成排除"] });
	const ids = (result: Awaited<ReturnType<typeof findRaw>>) =>
		result.results.map((row) => row.person.personId);

	before(async () => {
		await resetSemanticsData();
		await seed([
			{
				personId: "N1",
				name: "合成保留经历",
				school: "合成大学_%",
				segments: [
					{
						title: "工程师",
						company: "合成保留公司",
						kind: "external",
						months: 12,
					},
					{
						title: "工程师",
						company: "合成排除公司",
						kind: "external",
						months: 6,
					},
					{
						title: "工程师",
						department: "合成部门",
						departmentPath: "合成总部/合成排除部门",
						months: 12,
					},
				],
			},
			{
				personId: "N2",
				name: "合成排除事业部",
				school: "合成大学_%",
				segments: [
					{ title: "工程师", department: "合成排除事业部", months: 12 },
				],
			},
			{
				personId: "N3",
				name: "合成相近校名",
				school: "合成大学甲乙",
				segments: [{ title: "工程师", department: "合成其他部门", months: 12 }],
			},
			{
				personId: "N4",
				name: "合成无经历",
				school: "合成大学_%",
				segments: [],
			},
			{
				personId: "N5",
				name: "合成待业",
				school: "合成大学_%",
				segments: [
					{
						unemployed: true,
						kind: "external",
						company: "合成排除公司",
						months: 12,
					},
				],
			},
		]);
	});

	after(resetSemanticsData);

	for (const [name, base] of [
		["人员查询", person("school", "合成大学")],
		["经历查询", claim("工程师")],
	] as const) {
		test(`${name}的公司、部门筛选与背景门槛一致，和排除同时生效`, async () => {
			for (const [more, field, names, expected] of [
				[[], "company", ["合成排除公司"], ["N1"]],
				[[], "department", ["合成排除部门"], ["N1"]],
				[[], "department", ["合成排除"], ["N1", "N2"]],
				[[], "company", ["合成排除公司", "合成保留公司"], ["N1"]],
				[[exclude], "department", ["合成排除"], ["N2"]],
				[[exclude], "company", ["合成保留公司"], []],
			] as const) {
				const conditions = [base, ...more];
				const view = await findRaw({ conditions }, null, { [field]: names });
				const gate = await findRaw(
					{
						conditions: [...conditions, experience({ [field]: names })],
					},
					null,
				);
				assert.deepEqual(ids(view).sort(), expected);
				assert.equal(view.total, expected.length);
				assert.deepEqual(ids(view), ids(gate));
				assert.deepEqual(view.facets, gate.facets);
			}
		});

		test(`${name}的学校筛选与人员门槛一致，百分号和下划线按字面匹配`, async () => {
			const conditions = [base];
			const view = await findRaw({ conditions }, null, {
				school: ["合成大学_%"],
			});
			const gate = await findRaw(
				{
					conditions: [...conditions, person("school", "合成大学_%")],
				},
				null,
			);
			assert.deepEqual(
				ids(view),
				name === "人员查询" ? ["N1", "N2", "N4", "N5"] : ["N1", "N2"],
			);
			assert.deepEqual(ids(view), ids(gate));
			assert.deepEqual(view.facets, gate.facets);
		});
	}
});

describe("人员与经历候选集合语义", () => {
	const school = person("school", "合成大学");
	const internal = experience({ kind: "internal" });
	const find = (more: QueryCondition[] = [], filters = {}) =>
		findRaw({ conditions: [school, ...more] }, null, filters);
	const ids = (result: Awaited<ReturnType<typeof find>>) =>
		result.results.map((row) => row.person.personId);

	before(async () => {
		await resetSemanticsData();
		await seed([
			{
				personId: "P1",
				name: "合成无经历",
				school: "合成大学",
				education: "本科",
				recruitment: "校招",
				curLevel: "P6",
				segments: [],
			},
			{
				personId: "P2",
				name: "合成待业",
				school: "合成大学",
				education: "硕士",
				recruitment: "校招",
				curLevel: "P7",
				segments: [{ kind: "external", unemployed: true, months: 6 }],
			},
			{
				personId: "P3",
				name: "合成任职",
				school: "合成大学",
				education: "硕士",
				recruitment: "社招",
				curLevel: "P7",
				segments: [{ title: "工程师", months: 12 }],
			},
			{
				personId: "P4",
				name: "合成其他学校",
				school: "另一大学",
				education: "博士",
				segments: [{ title: "工程师", months: 12 }],
			},
		]);
	});

	after(resetSemanticsData);

	test("人的条件不要求工作经历；人员分面含全部候选，经历分面只含实际工作经历", async () => {
		const result = await find();
		assert.deepEqual(ids(result), ["P1", "P2", "P3"]);
		assert.equal(result.total, 3);
		assert.deepEqual(
			result.facets.level.map((row) => [row.value, row.n]),
			[
				["P6", 1],
				["P7", 2],
			],
		);
		assert.equal(
			result.facets.education.find((row) => row.value === "硕士")?.n,
			2,
		);
		assert.deepEqual(result.facets.kind, [{ value: "internal", n: 1 }]);
		assert.equal(result.facets.minMonths.find((row) => row.value === 12)?.n, 1);
		assert.ok(!result.results.some((row) => "evidence" in row));
	});

	test("人员筛选保留无经历的人，经历筛选与背景门槛要求有效工作经历", async () => {
		assert.deepEqual(ids(await find([], { education: ["本科"] })), ["P1"]);
		assert.deepEqual(ids(await find([], { kind: "internal" })), ["P3"]);
		assert.deepEqual(ids(await find([], { minMonths: 12 })), ["P3"]);
		assert.equal((await find([], { kind: "external" })).total, 0);
		assert.deepEqual(ids(await find([internal])), ["P3"]);
	});

	test("只有加分的人的条件时全部员工进入名单，满足偏好的在前", async () => {
		const result = await findRaw(
			{
				conditions: [person("education", "硕士", "boost")],
			},
			null,
		);
		assert.deepEqual(ids(result), ["P2", "P3", "P1", "P4"]);
	});

	test("经历偏好只排序，不缩小人员候选；没有经历的人仍保留", async () => {
		const boost = claim("工程师", { mode: "boost" });
		const plain = await find();
		const boosted = await find([boost]);
		assert.deepEqual(new Set(ids(boosted)), new Set(ids(plain)));
		assert.equal(ids(boosted)[0], "P3");
		assert.deepEqual(boosted.facets, plain.facets);
		assert.deepEqual(ids(await find([boost], { education: ["本科"] })), ["P1"]);
		const everyone = await findRaw({ conditions: [boost] }, null);
		assert.equal(everyone.total, 4);
		assert.equal(
			(
				await findRaw(
					{ conditions: [claim("不存在的合成技能", { mode: "boost" })] },
					null,
				)
			).total,
			4,
		);
	});

	test("排除按人生效：有那种经历的人不在名单上，没有经历的人不受影响", async () => {
		const exclude = experience({ mode: "exclude", kind: "internal" });
		const result = await find([exclude]);
		assert.deepEqual(ids(result), ["P1", "P2"], "P3 有一段公司内任职");
		assert.deepEqual(result.facets.kind, []);
		assert.equal(
			(await find([exclude, internal])).total,
			0,
			"要有、又不能有同一种经历：没有这样的人",
		);
	});
});
