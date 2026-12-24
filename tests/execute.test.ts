import assert from "node:assert/strict";
import { after, before, beforeEach, describe, test } from "node:test";
import { UI_ORIGIN } from "#/kernel/audit";
import { TRUE } from "#/kernel/search/predicate";
import type { QueryCondition, SearchSpec } from "#/kernel/search/query";
import type { Listing } from "#/kernel/search/result";
import { RESULT_MAX } from "#/kernel/search/weights";
import {
	account,
	conclude,
	judged,
	openSearch,
	seed,
	seedStream,
	setup,
} from "./fixture";
import { listing } from "./listing";

const teardown = await setup();
after(teardown);

const { execute, probe, selection } = listing(
	await import("#/capabilities/search/execute"),
);
const { db, pool } = await import("#/platform/db");
const { employeeRecord } = await import("#/platform/db/schema");

let task: string;
beforeEach(async () => {
	task = await openSearch();
});

const { written } = await import("./written");

const query = (...conditions: QueryCondition[]): SearchSpec => ({
	conditions,
});
const ids = (list: { person: { personId: string } }[]) =>
	list.map((r) => r.person.personId);
const evidence = (outcome: Listing) => {
	if (outcome.order !== "evidence") throw new Error("该是按证据排的名单");
	return outcome;
};
/** 全部候选人，按核验先后；名单之外的人也在里面。 */
const pooled = async (spec: SearchSpec, root = task) =>
	evidence(await execute(spec, root, {}, RESULT_MAX, "pool")).results;

const highTwice = written({
	id: "high",
	label: "近三年绩效至少两次 A 及以上",
	mode: "must",
	from: "person",
	where:
		"(select count(*) from rating r where r.person_id = p.person_id and r.stream = 'perf' and r.period_end >= current_date - interval '3 years' and r.value_rank >= (select s.rank from scale s where s.stream = 'perf' and s.value = :band)) >= :times",
	params: { band: "A", times: 2 },
});

const twoInARow = written({
	id: "row",
	label: "连续两期绩效 A 及以上",
	mode: "must",
	from: "person",
	where:
		"exists (select 1 from rating a join rating b on b.person_id = a.person_id and b.stream = a.stream and b.period_start = a.period_end + 1 where a.person_id = p.person_id and a.stream = 'perf' and a.value_rank >= (select s.rank from scale s where s.stream = 'perf' and s.value = :band) and b.value_rank >= (select s.rank from scale s where s.stream = 'perf' and s.value = :band))",
	params: { band: "A" },
});

const neverC = written({
	id: "never",
	label: "有绩效记录，从没拿过 C",
	mode: "must",
	from: "person",
	where:
		"exists (select 1 from rating r where r.person_id = p.person_id and r.stream = 'perf') and not exists (select 1 from rating r where r.person_id = p.person_id and r.stream = 'perf' and r.value = :low)",
	params: { low: "C" },
});

const atJiachen = written({
	id: "rec",
	label: "在甲辰科技做推荐系统的那段经历",
	mode: "must",
	from: "experience",
	seek: { patterns: ["推荐系统"] },
	where: "e.kind = 'external' and e.company ilike :c",
	params: { c: "%甲辰科技%" },
});

const noIntern = written({
	id: "intern",
	label: "做过实习",
	mode: "exclude",
	from: "experience",
	where: "e.title ilike :t",
	params: { t: "%实习%" },
});

before(async () => {
	const { rows } = await pool.query<{ today: string }>(
		"select current_date::text as today",
	);
	const today = new Date(`${rows[0]?.today}T00:00:00Z`);
	const iso = (d: Date) => d.toISOString().slice(0, 10);
	const half = (k: number) => {
		const at =
			today.getUTCFullYear() * 2 + (today.getUTCMonth() < 6 ? 0 : 1) - k;
		const year = Math.floor(at / 2);
		return at % 2 === 0
			? { periodStart: `${year}-01-01`, periodEnd: `${year}-06-30` }
			: { periodStart: `${year}-07-01`, periodEnd: `${year}-12-31` };
	};
	const sixHalves = (personId: string, values: string[]) =>
		values.map((value, i) => ({ personId, value, ...half(i + 1) }));
	const threeYearsAndADayAgo = new Date(today);
	threeYearsAndADayAgo.setUTCFullYear(today.getUTCFullYear() - 3);
	threeYearsAndADayAgo.setUTCDate(threeYearsAndADayAgo.getUTCDate() - 1);
	const outside = new Date(threeYearsAndADayAgo);
	outside.setUTCMonth(outside.getUTCMonth() - 6);

	const external = (company: string, months: number, more = {}) => ({
		kind: "external" as const,
		months,
		company,
		title: "算法工程师",
		extracted: { skills: ["推荐系统"] },
		...more,
	});
	await seed([
		...["R1", "R2", "R3", "R4", "R5", "R6"].map((personId) => ({
			personId,
			name: `合成${personId}`,
			segments: [],
		})),
		{
			personId: "E1",
			name: "合成E1",
			education: "硕士",
			segments: [
				external("甲辰科技", 12, { endDate: "2022-12-31" }),
				external("乙未网络", 96),
			],
		},
		{
			personId: "E2",
			name: "合成E2",
			education: "硕士",
			segments: [external("甲辰科技", 36)],
		},
		{
			personId: "E3",
			name: "合成E3",
			education: "硕士",
			segments: [external("乙未网络", 60)],
		},
		{
			personId: "E4",
			name: "合成E4",
			education: "硕士",
			segments: [external("甲辰科技", 6, { title: "推荐系统实习生" })],
		},
	]);
	await seedStream({
		stream: "perf",
		kind: "rating",
		label: "绩效",
		period: "半年",
		scale: ["C", "B", "B+", "A", "A+"],
		records: [
			...sixHalves("R1", ["A", "B", "A", "B", "B", "B"]),
			...sixHalves("R2", ["B", "A", "B", "B", "B", "B"]),
			{
				personId: "R2",
				value: "A",
				periodStart: iso(outside),
				periodEnd: iso(threeYearsAndADayAgo),
			},
			...sixHalves("R3", ["B", "B", "B", "B", "B", "B"]),
			...sixHalves("R4", ["A", "A"]),
			...sixHalves("R6", ["A", "A", "C"]),
		],
	});
});

describe("按期记录的门槛：三年内两次高绩效", () => {
	test("缺的期不算低也不算高；边界外的一次不算；没有记录的人不满足", async () => {
		const outcome = await execute(query(highTwice), task);
		assert.deepEqual(ids(outcome.results).sort(), ["R1", "R4", "R6"]);
		assert.equal(outcome.total, 3);
		const tried = await probe(query(highTwice), task);
		assert.deepEqual(tried.conditions, [{ id: "high", people: 3 }]);
		assert.deepEqual(tried.whole, { total: 3 });
	});

	test("连续两期：两期首尾相接", async () => {
		const outcome = await execute(query(twoInARow), task);
		assert.deepEqual(ids(outcome.results).sort(), ["R4", "R6"]);
	});

	test("从没拿过 C：没有任何记录的人不因此满足", async () => {
		const outcome = await execute(query(neverC), task);
		assert.deepEqual(ids(outcome.results).sort(), ["R1", "R2", "R3", "R4"]);
	});

	test("记录只是门槛：和经历主张一起时只定去留，证据和累计时长仍只来自那段经历", async () => {
		const records = ["2025-01-01", "2025-07-01"].map((periodStart) => ({
			personId: "E1",
			stream: "perf",
			value: "A+",
			periodStart,
			periodEnd: periodStart
				.replace(/01-01$/, "06-30")
				.replace(/07-01$/, "12-31"),
		}));
		await db.insert(employeeRecord).values(records);
		try {
			const outcome = await execute(query(atJiachen, highTwice), task);
			assert.equal(outcome.order, "evidence");
			if (outcome.order !== "evidence") return;
			assert.deepEqual(ids(outcome.results), ["E1"], "E2 没有绩效记录");
			const [e1] = outcome.results;
			assert.deepEqual(
				[...new Set(e1?.evidence.map((e) => e.company))],
				["甲辰科技"],
				"记录不产出证据行",
			);
			assert.equal(e1?.basis[0]?.months, 12);
			assert.equal(e1?.basis.length, 1, "只有经历主张有依据");
		} finally {
			await pool.query("delete from employee_record where person_id = 'E1'");
		}
	});
});

describe("限定公司的经历", () => {
	test("名单、证据、累计时长、名次都只用甲辰那段；有实习那一段的人被排除", async () => {
		const outcome = await execute(query(atJiachen, noIntern), task);
		assert.equal(outcome.order, "evidence");
		if (outcome.order !== "evidence") return;
		assert.deepEqual(ids(outcome.results), ["E2", "E1"], "E2 在 E1 前");
		const [e2, e1] = outcome.results;
		for (const r of outcome.results)
			for (const e of r.evidence)
				assert.equal(e.company, "甲辰科技", `${r.person.personId} 的证据`);
		assert.equal(e1?.basis[0]?.months, 12, "乙未那 96 个月不算");
		assert.equal(e2?.basis[0]?.months, 36);
		assert.equal(outcome.total, 2);
		const education = outcome.facets.education.reduce((n, f) => n + f.n, 0);
		assert.equal(education, outcome.total, "分面人数与总数一致");
	});

	test("试跑每条单独数人，谁也不改别的条件读到的：排除数的是它最多会拦下的人", async () => {
		const tried = await probe(query(atJiachen, noIntern), task);
		assert.deepEqual(tried.conditions, [
			{ id: "rec", people: 3 },
			{ id: "intern", people: 1 },
		]);
		assert.deepEqual(tried.whole, { total: 2 });
	});

	test("只剩排除也出名单：它和门槛一样只定去留，人才库里没有这种经历的人都在", async () => {
		for (const conditions of [
			[noIntern],
			[{ ...atJiachen, off: "user" as const }, noIntern],
		]) {
			const outcome = await execute(query(...conditions), task);
			assert.equal(outcome.order, "person");
			const listed = ids(outcome.results);
			assert.ok(listed.includes("E1") && listed.includes("R1"));
			assert.ok(!listed.includes("E4"), "E4 有一段实习");
			assert.equal(outcome.empty, null);
			const tried = await probe(query(...conditions), task);
			assert.deepEqual(tried.conditions, [{ id: "intern", people: 1 }]);
			assert.deepEqual(tried.whole, { total: outcome.total });
		}
	});

	test("排除说的是人：别的段再合格，有一段这样的经历就不在名单上", async () => {
		const anyRec: QueryCondition = {
			...atJiachen,
			id: "any",
			predicate: TRUE,
		};
		const atYiwei = written({
			id: "yiwei",
			label: "在乙未网络待过",
			mode: "exclude",
			from: "experience",
			where: "e.company ilike :c",
			params: { c: "%乙未网络%" },
		});
		const outcome = await execute(query(anyRec, atYiwei), task);
		assert.deepEqual(
			ids(outcome.results).sort(),
			["E2", "E4"],
			"E1 在甲辰那段合格，但他也在乙未待过",
		);
	});

	test("排除不改别的条件读到的数据：写成经历条件还是人的条件，名单一样", async () => {
		const atCompany = written({
			id: "jiachen",
			label: "待过甲辰科技",
			mode: "must",
			from: "experience",
			where: "e.company ilike :c",
			params: { c: "%甲辰科技%" },
		});
		const viaPerson = written({
			id: "jiachen",
			label: "待过甲辰科技",
			mode: "must",
			from: "person",
			where:
				"exists (select 1 from experience x where x.person_id = p.person_id and x.company ilike :c)",
			params: { c: "%甲辰科技%" },
		});
		const asSegment = await execute(query(atCompany, noIntern), task);
		const asPerson = await execute(query(viaPerson, noIntern), task);
		assert.deepEqual(ids(asSegment.results).sort(), ["E1", "E2"]);
		assert.deepEqual(ids(asPerson.results).sort(), ["E1", "E2"]);
		const tried = await probe(query(viaPerson, noIntern), task);
		assert.deepEqual(
			tried.conditions,
			[
				{ id: "jiachen", people: 3 },
				{ id: "intern", people: 1 },
			],
			"待过甲辰的三个人都数到：E4 的实习段照样读得到",
		);
	});

	test("排除跑不了：试跑把问题记在它自己身上，不数人；执行时整份不能执行", async () => {
		const broken = written({
			...noIntern,
			where: "e.title ~ '实习('",
		});
		const tried = await probe(query(atJiachen, broken), task);
		const [fine, unusable] = tried.conditions;
		assert.deepEqual(fine, { id: "rec", people: 3 });
		assert.ok(unusable && "problem" in unusable && !("people" in unusable));
		assert.match(unusable.problem, /2201B/);
		assert.equal(tried.whole, null);
		await assert.rejects(execute(query(atJiachen, broken), task));
	});

	test("不写排除时实习那段是合格证据", async () => {
		const outcome = await execute(query(atJiachen), task);
		assert.deepEqual(ids(outcome.results).sort(), ["E1", "E2", "E4"]);
	});
});

describe("写了判据的条件：一段经历算不算听确认过的结论", () => {
	const risk = (criterion: string) => judged("风控", ["风控"], criterion);
	const listed = (outcome: Listing) => ids(outcome.results).sort();
	const readingOf = (outcome: Listing) => {
		const { excluded, unread, frontier, frontierUnread } = evidence(outcome);
		return [excluded, unread, frontier, frontierUnread];
	};
	before(async () => {
		const one = (
			personId: string,
			curLevel: string,
			title: string,
			more = {},
		) => ({
			personId,
			name: `合成${personId}`,
			curLevel,
			segments: [{ title, months: 36, ...more }],
		});
		await seed([
			one("T1", "P8", "风控策略专家"),
			one("T2", "P7", "风控运营"),
			one("T3", "P6", "风控系统销售"),
			one("T4", "P5", "产品经理", { description: "负责过风控策略的项目" }),
			one("T6", "P9", "行政主管"),
			{
				personId: "T5",
				name: "合成T5",
				segments: [
					{ title: "风控策略负责人", months: 24 },
					{ title: "风控系统售前", months: 12 },
				],
			},
		]);
	});

	test("名单只列确认的人：核验前是空的，之后总数、分面与分页只数他们；不符与未读各自报数，跨轮共用结论", async () => {
		const criterion = "风控从业";
		const q = query(risk(criterion));
		const first = evidence(await execute(q, task));
		assert.ok(first.verifiable);
		assert.equal(first.total, 0);
		assert.equal(first.empty, null, "还没读完不算没有结果");
		assert.deepEqual(first.facets.level, []);
		assert.deepEqual(readingOf(first), [0, 5, 5, 5]);
		const queue = await pooled(q);
		assert.equal(queue.length, 5);
		assert.ok(queue.every((r) => r.verification.status === "pending"));
		assert.deepEqual(
			(await probe(q, task)).whole,
			{ total: 5 },
			"试搜数的是全部候选人",
		);

		await conclude(task, criterion, false, ["T1"]);
		await conclude(task, criterion, true, ["T2", "T3"]);
		await conclude(task, criterion, true, ["T1"]);
		const task2 = await openSearch();
		const next = evidence(await execute(q, task2));
		assert.deepEqual(listed(next), ["T2", "T3"]);
		assert.equal(next.total, 2);
		assert.deepEqual(readingOf(next), [1, 2, 5, 2]);
		assert.deepEqual(
			next.facets.level.map(({ value, n }) => [value, n]),
			[
				["P6", 1],
				["P7", 1],
			],
		);
		assert.deepEqual(
			(await pooled(q, task2)).map((r) => r.person.personId),
			queue.map((r) => r.person.personId),
			"先看谁不随结论变",
		);
		const excluded = evidence(
			await execute(q, task2, {}, RESULT_MAX, "excluded"),
		);
		assert.deepEqual(ids(excluded.results), ["T1"]);
		assert.equal(excluded.results[0]?.verification.status, "unfit");
		assert.equal(excluded.total, 2, "看不符的人时，总数与分面仍是名单的");
		assert.deepEqual(excluded.facets, next.facets);
	});

	test("名单与不符的人各自分页，前一页是后一页的前缀；筛选对两边同样生效", async () => {
		const criterion = "风控分页";
		const q = query(risk(criterion));
		await conclude(task, criterion, true, ["T1", "T2"]);
		await conclude(task, criterion, false, ["T3", "T4", "T5"]);
		for (const [view, size] of [
			["roster", 2],
			["excluded", 3],
		] as const) {
			const page = async (limit: number) =>
				ids((await execute(q, task, {}, limit, view)).results);
			const all = await page(RESULT_MAX);
			assert.equal(all.length, size);
			for (let limit = 1; limit <= size; limit++)
				assert.deepEqual(await page(limit), all.slice(0, limit));
		}
		const only = evidence(
			await execute(q, task, { level: ["P5"] }, RESULT_MAX, "excluded"),
		);
		assert.deepEqual(ids(only.results), ["T4"]);
		assert.deepEqual(only.empty, {
			kind: "allExcluded",
			excluded: 1,
			remaining: 0,
		});
	});

	test("读过的人都不符时说明不符与没读的人数，一个候选人都没有时仍是原来的原因", async () => {
		const criterion = "风控全不符";
		const q = query(risk(criterion));
		await conclude(task, criterion, false, ["T1", "T2", "T3", "T4"]);
		assert.equal((await execute(q, task)).empty, null, "还有一人没读完");
		await conclude(task, criterion, false, ["T5"]);
		assert.deepEqual((await execute(q, task)).empty, {
			kind: "allExcluded",
			excluded: 5,
			remaining: 0,
		});
		assert.deepEqual((await execute(q, task, { level: ["P1"] })).empty, {
			kind: "filtered",
		});
		assert.equal(
			(await execute(query(judged("没有", ["不存在的词"], "没有")), task)).empty
				?.kind,
			"unmet",
		);
	});

	test("段的内容或解析结果变了，确认过的结论对不上：按没确认过算；变回去又对得上", async () => {
		const criterion = "本人做风控策略";
		await conclude(task, criterion, true, ["T1"]);
		await conclude(task, criterion, false, ["T2", "T3", "T4", "T5"]);
		const seen = async () => {
			const people = await pooled(query(risk(criterion)));
			return people.find((r) => r.person.personId === "T1")?.verification
				.status;
		};
		const read = "fit";
		const unread = "pending";
		assert.deepEqual(await seen(), read);
		try {
			await pool.query(
				"update experience set description = '后来补的一句' where person_id = 'T1'",
			);
			assert.deepEqual(await seen(), unread, "内容变了");
			await pool.query(
				"update experience set description = '' where person_id = 'T1'",
			);
			assert.deepEqual(await seen(), read);
			await pool.query(
				"update experience set extract_applied = '新说法' where person_id = 'T1'",
			);
			assert.deepEqual(await seen(), unread, "抽取产出改变");
			await pool.query(
				"update experience set extract_applied = null, align_applied = '旧提示' where person_id = 'T1'",
			);
			assert.deepEqual(await seen(), read, "对齐用哪版提示词不影响结论");
			await pool.query(
				"update experience set seq_inferred_l1 = '新序列' where person_id = 'T1'",
			);
			assert.deepEqual(await seen(), unread, "对齐产出改变");
		} finally {
			await pool.query(
				"update experience set description = '', extract_applied = null, seq_inferred_l1 = '', align_applied = null where person_id = 'T1'",
			);
		}
	});

	test("带判据的排除项：没读完的人不上名单，确认踩中的归入不符，没有这类经历的人直接留下", async () => {
		const criterion = "排除风控";
		const veto = { ...risk(criterion), mode: "exclude" as const };
		const candidates = await pooled(query(veto));
		const before = evidence(await execute(query(veto), task, {}, RESULT_MAX));
		assert.equal(before.unread, 5);
		assert.equal(before.total, candidates.length - 5);
		assert.ok(listed(before).includes("E1"));
		assert.deepEqual((await probe(query(veto), task)).whole, {
			total: candidates.length,
		});
		await conclude(task, criterion, true, ["T1"]);
		await conclude(task, criterion, false, ["T2"]);
		const after = evidence(await execute(query(veto), task, {}, RESULT_MAX));
		assert.deepEqual(
			listed(after),
			[...listed(before), "T2"].sort(),
			"读过没踩的人进名单",
		);
		assert.deepEqual([after.excluded, after.unread], [1, 3]);
		const excluded = evidence(
			await execute(query(veto), task, {}, RESULT_MAX, "excluded"),
		);
		assert.deepEqual(ids(excluded.results), ["T1"]);
		assert.equal(excluded.results[0]?.verification.claims[0]?.status, "fit");

		const sales = judged("销售", ["销售"], "本人做销售", { mode: "exclude" });
		const both = query(risk("排除前的风控"), sales);
		await conclude(task, "本人做销售", true, ["T3"]);
		const sunk = evidence(await execute(both, task));
		assert.equal(sunk.total, 0);
		assert.deepEqual(
			[sunk.excluded, sunk.unread],
			[1, 4],
			"踩中就定，不等必须项",
		);
	});

	test("不带判据的排除项仍是确定的排除：任职记录、岗位或技能命中即不在名单上，只在原文里提过的留下", async () => {
		const hard: QueryCondition = {
			id: "no-risk",
			label: "做过风控",
			mode: "exclude",
			from: "experience",
			seek: { patterns: ["风控"] },
			predicate: TRUE,
		};
		const outcome = await execute(query(hard), task, {}, 500);
		assert.equal(outcome.order, "person");
		assert.deepEqual(
			ids(outcome.results).filter((id) => /^T[1-5]$/.test(id)),
			["T4"],
		);
		assert.ok(ids(outcome.results).includes("E1"));
	});

	test("只有加分项要核验：没命中或核验不符的人不判不符，只是没拿到加分", async () => {
		const criterion = "加分的风控";
		const senior = written({
			id: "senior",
			label: "职级 P6 及以上",
			mode: "must",
			from: "person",
			where: "p.level_rank >= :rank",
			params: { rank: 6 },
		});
		const q = query(senior, { ...risk(criterion), mode: "boost" });
		await conclude(task, criterion, false, ["T1"]);
		await conclude(task, criterion, true, ["T2"]);
		const outcome = evidence(await execute(q, task, {}, 500));
		const seen = new Map(
			outcome.results.map((r) => [r.person.personId, r.verification]),
		);
		assert.equal(seen.get("T1")?.status, "neutral");
		assert.equal(seen.get("T1")?.claims[0]?.status, "unfit");
		assert.equal(seen.get("T2")?.status, "fit");
		assert.equal(seen.get("T3")?.status, "pending");
		assert.ok(!seen.has("T4"), "职级不够的人不在名单上");
		const missed = outcome.results.filter(
			(r) => r.verification.claims[0]?.status === "absent",
		);
		assert.ok(ids(missed).includes("T6"), "职级够、没做过风控的人也在名单上");
		assert.ok(missed.every((r) => r.verification.status === "neutral"));
		assert.ok(outcome.results.every((r) => r.verification.status !== "unfit"));
	});
	test("正则写不对：试跑把问题记在这一条上，执行时整份不能执行", async () => {
		const broken = judged("坏正则", ["风控("], "本人做风控策略");
		const tried = await probe(query(broken), task);
		const [unusable] = tried.conditions;
		assert.ok(unusable && "problem" in unusable && !("people" in unusable));
		assert.match(unusable.problem, /正则「风控\(」写不对/);
		assert.equal(tried.whole, null);
		await assert.rejects(execute(query(broken), task), /坏正则.*不能执行/);
	});
});

describe("选中了什么：验收给条件认身份", () => {
	const excludeAt = (id: string, company: string, months: number) =>
		written({
			id,
			label: `${company}那段不算`,
			mode: "exclude",
			from: "experience",
			where: "e.company ilike :c and e.months = :m",
			params: { c: `%${company}%`, m: months },
		});
	const selected = async (c: QueryCondition) => {
		const [one] = await selection(query(c));
		assert.ok(one?.selected, one?.problem ?? "没有跑");
		return one.selected;
	};
	const people = (list: string[]) =>
		[...new Set(list.map((s) => s.split(":")[0]))].sort();

	test("同一个人的两段：人一样，段不一样", async () => {
		const jia = await selected(excludeAt("jia", "甲辰科技", 12));
		const yi = await selected(excludeAt("yi", "乙未网络", 96));
		assert.deepEqual(people(jia), ["E1"]);
		assert.deepEqual(people(yi), ["E1"]);
		assert.equal(jia.length, 1);
		assert.equal(yi.length, 1);
		assert.notDeepEqual(jia, yi);
		assert.match(jia[0] ?? "", /^E1:\d+$/);
	});

	test("同一个要求的两种写法选中同样的段；人的条件列的是人", async () => {
		const loose = written({
			...atJiachen,
			where: "e.company ilike :c",
			params: { c: "%甲辰科技%" },
		});
		assert.deepEqual(await selected(loose), await selected(atJiachen));
		assert.deepEqual(await selected(highTwice), ["R1", "R4", "R6"]);
	});

	test("试跑的人数就是选中的人数：同一份语句", async () => {
		const longOnes = written({
			id: "long",
			label: "外部累计五年",
			mode: "must",
			from: "experience",
			where: "e.kind = 'external'",
			minMonths: 60,
		});
		const all = query(atJiachen, noIntern, longOnes, highTwice);
		const [tried, lists] = await Promise.all([
			probe(all, task),
			selection(all),
		]);
		assert.deepEqual(
			tried.conditions.map((c) => ("people" in c ? c.people : null)),
			lists.map((l) => (l.selected ? people(l.selected).length : null)),
		);
		assert.deepEqual(people(lists[2]?.selected ?? []), ["E1", "E3"]);
		assert.equal(lists[2]?.selected?.length, 3, "累计够了的人的每一段");
	});
});

describe("同一段经历出现在两份资料里：人事资料和上传的简历都写了它", () => {
	const COMPANY = "丁酉数据";
	const atDingyou = written({
		id: "twin",
		label: "在丁酉数据的那段经历",
		mode: "must",
		from: "experience",
		seek: { patterns: ["数据治理"] },
		where: "e.company ilike :c",
		params: { c: `%${COMPANY}%` },
	});
	let hris: number;
	let resume: number;

	before(async () => {
		await seed([
			{
				personId: "D1",
				name: "合成D1",
				segments: [
					{
						kind: "external",
						months: 24,
						company: COMPANY,
						title: "数据治理专家",
						extracted: { skills: ["数据治理"] },
					},
				],
			},
		]);
		// 同一个人又有一份人人可见的简历，写了一模一样的一段：内容键相同，只是挂在另一份资料下。
		const {
			rows: [source],
		} = await pool.query<{ id: string }>(
			`with file as (
				insert into resume_file(sha256,size_bytes) values(repeat('d', 64), 1) returning id
			)
			insert into profile_source(person_id,source_kind,visibility,org_path,active,captured_day,name,
				resume_file_id,filename,parsed,contacts)
			select 'D1','pdf_resume','public',null,true,current_date,'合成D1',
				file.id,'合成简历.pdf','{}'::jsonb,'{}'::jsonb from file returning id`,
		);
		assert.ok(source);
		const { rows } = await pool.query<{ id: number; twin: number }>(
			`with original as (
				select * from experience where person_id = 'D1'
			), copy as (
				insert into experience(source_id,person_id,kind,unemployed,start_date,end_date,company,
					department,department_path,company_meta,title,seq_l1,seq_l2,seq_l3,level,description,months)
				select $1,person_id,kind,unemployed,start_date,end_date,company,
					department,department_path,company_meta,title,seq_l1,seq_l2,seq_l3,level,description,months
				from original returning id
			)
			select original.id, copy.id as twin from original, copy`,
			[source.id],
		);
		assert.equal(rows.length, 1);
		hris = rows[0]?.id as number;
		resume = rows[0]?.twin as number;
		await pool.query(
			`insert into experience_phrase(experience_id,route,phrase_id,engagement)
			 select $2,route,phrase_id,engagement from experience_phrase where experience_id=$1`,
			[hris, resume],
		);
		const { rows: keys } = await pool.query<{ n: number }>(
			"select count(distinct content_key)::int as n from experience where person_id = 'D1'",
		);
		assert.equal(keys[0]?.n, 1, "两份资料里的这一段是同一个内容键");
	});

	test("名单、段数、依据和累计月数都只算一次", async () => {
		const outcome = evidence(await execute(query(atDingyou), task));
		assert.deepEqual(ids(outcome.results), ["D1"]);
		assert.equal(outcome.total, 1);
		const [d1] = outcome.results;
		assert.equal(d1?.evidence.length, 1);
		assert.equal(d1?.basis[0]?.months, 24, "24 个月不因为两份资料变成 48");

		const [selected] = await selection(query(atDingyou));
		assert.deepEqual(selected?.selected, [`D1:${hris}`]);

		const longEnough = { ...atDingyou, minMonths: 36 };
		assert.equal((await execute(query(longEnough), task)).total, 0);
		assert.deepEqual((await probe(query(longEnough), task)).whole, {
			total: 0,
		});
	});

	test("模型写的条件读到的也是一段：数段数、加月数都不翻倍", async () => {
		const counted = (where: string) =>
			written({
				id: "count",
				label: "按丁酉数据的经历数人",
				mode: "must",
				from: "person",
				where,
				params: { c: `%${COMPANY}%` },
			});
		const once = counted(
			"(select count(*) from experience e where e.person_id = p.person_id and e.company ilike :c) = 1",
		);
		const months = counted(
			"(select sum(e.months) from experience e where e.person_id = p.person_id and e.company ilike :c) = 24",
		);
		for (const condition of [once, months]) {
			const [one] = await selection(query(condition));
			assert.deepEqual(one?.selected, ["D1"], one?.problem ?? "没有跑");
		}
	});

	test("核验只读一段，结论对两份资料都算数", async () => {
		const criterion = "本人负责数据治理";
		const q = query(judged("治理", ["数据治理"], criterion));
		const pending = (await pooled(q)).find((r) => r.person.personId === "D1");
		assert.equal(pending?.verification.status, "pending");
		assert.equal(pending?.evidence.length, 1);
		const { verificationInputs } = await import(
			"#/capabilities/search/execute"
		);
		const { withCorpusSnapshot } = await import("#/platform/db/snapshot");
		const [toRead] = await withCorpusSnapshot({ chain: task }, (store) =>
			verificationInputs(store, q, {}, { personIds: ["D1"] }),
		);
		assert.deepEqual(
			toRead?.claims[0]?.segments.map((s) => s.experienceId),
			[hris],
			"交给模型读的只有最早那一份",
		);
		await conclude(task, criterion, true, ["D1"]);
		const settled = evidence(await execute(q, task)).results.find(
			(r) => r.person.personId === "D1",
		);
		assert.equal(settled?.verification.status, "fit");
		assert.equal(settled?.verification.claims[0]?.complete, true);
		assert.equal(settled?.evidence.length, 1);
	});

	test("只看得到简历那一份的账号照样看到这一段，不会因为去重变成没有", async () => {
		const { createTurn } = await import("#/capabilities/search/turn-store");
		const outsider = await account("hr.twin-outsider", ["合成别的集团"]);
		const { turnId } = await createTurn(
			outsider,
			{
				kind: "spec",
				spec: query(atDingyou),
			},
			UI_ORIGIN,
		);
		const outcome = evidence(await execute(query(atDingyou), turnId));
		assert.deepEqual(ids(outcome.results), ["D1"]);
		assert.equal(outcome.results[0]?.evidence.length, 1);
		assert.equal(outcome.results[0]?.basis[0]?.months, 24);
		assert.ok(resume > hris, "被去掉的是后来的那一份，而这个账号只看得到它");
	});
});
