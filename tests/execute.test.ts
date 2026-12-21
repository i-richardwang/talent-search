import assert from "node:assert/strict";
import { after, before, beforeEach, describe, test } from "node:test";
import type { SearchOutcome } from "#/capabilities/search/result";
import type { Query, QueryCondition } from "#/kernel/search/query";
import {
	conclude,
	judged,
	openSearch,
	seed,
	seedStream,
	setup,
} from "./fixture";

const teardown = await setup();
after(teardown);

const { execute, probe, selection } = await import(
	"#/capabilities/search/execute"
);
const { db, pool } = await import("#/platform/db");
const { employeeRecord } = await import("#/platform/db/schema");

let task: string;
beforeEach(async () => {
	task = await openSearch();
});

const query = (...conditions: QueryCondition[]): Query => ({ conditions });
const ids = (list: { person: { personId: string } }[]) =>
	list.map((r) => r.person.personId);
const evidence = (outcome: SearchOutcome) => {
	if (outcome.order !== "evidence") throw new Error("该是按证据排的名单");
	return outcome;
};

const highTwice: QueryCondition = {
	id: "high",
	label: "近三年绩效至少两次 A 及以上",
	mode: "must",
	from: "person",
	where:
		"(select count(*) from rating r where r.person_id = p.person_id and r.stream = 'perf' and r.period_end >= current_date - interval '3 years' and r.value_rank >= (select s.rank from scale s where s.stream = 'perf' and s.value = :band)) >= :times",
	params: { band: "A", times: 2 },
};

const twoInARow: QueryCondition = {
	id: "row",
	label: "连续两期绩效 A 及以上",
	mode: "must",
	from: "person",
	where:
		"exists (select 1 from rating a join rating b on b.person_id = a.person_id and b.stream = a.stream and b.period_start = a.period_end + 1 where a.person_id = p.person_id and a.stream = 'perf' and a.value_rank >= (select s.rank from scale s where s.stream = 'perf' and s.value = :band) and b.value_rank >= (select s.rank from scale s where s.stream = 'perf' and s.value = :band))",
	params: { band: "A" },
};

const neverC: QueryCondition = {
	id: "never",
	label: "有绩效记录，从没拿过 C",
	mode: "must",
	from: "person",
	where:
		"exists (select 1 from rating r where r.person_id = p.person_id and r.stream = 'perf') and not exists (select 1 from rating r where r.person_id = p.person_id and r.stream = 'perf' and r.value = :low)",
	params: { low: "C" },
};

const atJiachen: QueryCondition = {
	id: "rec",
	label: "在甲辰科技做推荐系统的那段经历",
	mode: "must",
	from: "experience",
	seek: { patterns: ["推荐系统"] },
	where: "e.kind = 'external' and e.company ilike :c",
	params: { c: "%甲辰科技%" },
};

const noIntern: QueryCondition = {
	id: "intern",
	label: "做过实习",
	mode: "exclude",
	from: "experience",
	where: "e.title ilike :t",
	params: { t: "%实习%" },
};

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
		assert.deepEqual(tried.conditions, [
			{ id: "high", people: 3, problem: null },
		]);
		assert.equal(tried.total, 3);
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
			{ id: "rec", people: 3, problem: null },
			{ id: "intern", people: 1, problem: null },
		]);
		assert.equal(tried.total, 2);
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
			assert.deepEqual(
				tried.conditions.flatMap((c) => (c.people === null ? [] : [c])),
				[{ id: "intern", people: 1, problem: null }],
			);
			assert.equal(tried.total, outcome.total);
		}
	});

	test("排除说的是人：别的段再合格，有一段这样的经历就不在名单上", async () => {
		const anyRec: QueryCondition = {
			...atJiachen,
			id: "any",
			where: "true",
			params: undefined,
		};
		const atYiwei: QueryCondition = {
			id: "yiwei",
			label: "在乙未网络待过",
			mode: "exclude",
			from: "experience",
			where: "e.company ilike :c",
			params: { c: "%乙未网络%" },
		};
		const outcome = await execute(query(anyRec, atYiwei), task);
		assert.deepEqual(
			ids(outcome.results).sort(),
			["E2", "E4"],
			"E1 在甲辰那段合格，但他也在乙未待过",
		);
	});

	test("排除不改别的条件读到的数据：写成经历条件还是人的条件，名单一样", async () => {
		const atCompany: QueryCondition = {
			id: "jiachen",
			label: "待过甲辰科技",
			mode: "must",
			from: "experience",
			where: "e.company ilike :c",
			params: { c: "%甲辰科技%" },
		};
		const viaPerson: QueryCondition = {
			id: "jiachen",
			label: "待过甲辰科技",
			mode: "must",
			from: "person",
			where:
				"exists (select 1 from experience x where x.person_id = p.person_id and x.company ilike :c)",
			params: { c: "%甲辰科技%" },
		};
		const asSegment = await execute(query(atCompany, noIntern), task);
		const asPerson = await execute(query(viaPerson, noIntern), task);
		assert.deepEqual(ids(asSegment.results).sort(), ["E1", "E2"]);
		assert.deepEqual(ids(asPerson.results).sort(), ["E1", "E2"]);
		const tried = await probe(query(viaPerson, noIntern), task);
		assert.deepEqual(
			tried.conditions,
			[
				{ id: "jiachen", people: 3, problem: null },
				{ id: "intern", people: 1, problem: null },
			],
			"待过甲辰的三个人都数到：E4 的实习段照样读得到",
		);
	});

	test("排除跑不了：试跑把问题记在它自己身上，不数人；执行时整份不能执行", async () => {
		const broken: QueryCondition = {
			...noIntern,
			where: "e.title ilike :t and e.months > :t::int",
		};
		const tried = await probe(query(atJiachen, broken), task);
		assert.equal(tried.conditions[0]?.people, 3);
		assert.equal(tried.conditions[1]?.people, null);
		assert.match(tried.conditions[1]?.problem ?? "", /22P02/);
		assert.equal(tried.total, null);
		await assert.rejects(execute(query(atJiachen, broken), task));
	});

	test("不写排除时实习那段是合格证据", async () => {
		const outcome = await execute(query(atJiachen), task);
		assert.deepEqual(ids(outcome.results).sort(), ["E1", "E2", "E4"]);
	});
});

describe("写了判据的条件：一段经历算不算听确认过的结论", () => {
	const risk = (criterion: string) => judged("风控", ["风控"], criterion);
	const listed = (outcome: SearchOutcome) => ids(outcome.results).sort();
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

	test("未核验与不符合都保留，名单、分面和试搜人数一致，缓存跨轮生效", async () => {
		const criterion = "风控从业";
		const q = query(risk(criterion));
		const first = evidence(await execute(q, task));
		assert.ok(first.verifiable);
		assert.ok(first.results.every((r) => r.verification.status === "pending"));
		assert.equal(first.total, 5);
		await conclude(task, criterion, false, ["T1"]);
		await conclude(task, criterion, true, ["T2"]);
		await conclude(task, criterion, true, ["T1"]);
		const next = evidence(await execute(q, await openSearch()));
		assert.equal(next.total, first.total);
		assert.deepEqual(first.facets, next.facets);
		assert.equal(next.results.at(-1)?.person.personId, "T1");
		assert.equal(next.results.at(-1)?.verification.status, "unfit");
		assert.equal(next.results[0]?.verification.status, "fit");
		assert.equal((await probe(q, task)).total, first.total);
		assert.deepEqual(listed(first), listed(next));
	});
	test("段的内容或解析结果变了，确认过的结论对不上：按没确认过算；变回去又对得上", async () => {
		const criterion = "本人做风控策略";
		await conclude(task, criterion, true, ["T1"]);
		await conclude(task, criterion, false, ["T2", "T3", "T4", "T5"]);
		const seen = async () => {
			const outcome = await execute(query(risk(criterion)), task);
			return evidence(outcome).results.find((r) => r.person.personId === "T1")
				?.verification.status;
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
				"update experience set extract_content_hash = '新说法' where person_id = 'T1'",
			);
			assert.deepEqual(await seen(), unread, "抽取产出改变");
			await pool.query(
				"update experience set extract_content_hash = null, align_prompt_hash = '旧提示' where person_id = 'T1'",
			);
			assert.deepEqual(await seen(), read, "提示词元数据不影响结论");
			await pool.query(
				"update experience set seq_inferred_l1 = '新序列' where person_id = 'T1'",
			);
			assert.deepEqual(await seen(), unread, "对齐产出改变");
		} finally {
			await pool.query(
				"update experience set description = '', extract_content_hash = null, seq_inferred_l1 = '', align_prompt_hash = null where person_id = 'T1'",
			);
		}
	});

	test("只有已核验符合的排除项会移出名单，包括仅排除的查询", async () => {
		const criterion = "排除风控";
		const q = query({ ...risk(criterion), mode: "exclude" });
		const before = evidence(await execute(q, task));
		assert.equal(
			before.results.find((r) => r.person.personId === "T1")?.verification
				.status,
			"pending",
		);
		await conclude(task, criterion, true, ["T1"]);
		await conclude(task, criterion, false, ["T2"]);
		const after = evidence(await execute(q, task));
		assert.equal(after.total, before.total - 1);
		assert.ok(!listed(after).includes("T1"));
		assert.equal(
			after.results.find((r) => r.person.personId === "T2")?.verification
				.status,
			"fit",
		);
	});
	test("正则写不对：试跑把问题记在这一条上，执行时整份不能执行", async () => {
		const broken = judged("坏正则", ["风控("], "本人做风控策略");
		const tried = await probe(query(broken), task);
		assert.equal(tried.conditions[0]?.people, null);
		assert.match(tried.conditions[0]?.problem ?? "", /正则「风控\(」写不对/);
		assert.equal(tried.total, null);
		await assert.rejects(execute(query(broken), task), /坏正则.*不能执行/);
	});
});

describe("选中了什么：验收给条件认身份", () => {
	const excludeAt = (id: string, company: string, months: number) =>
		({
			id,
			label: `${company}那段不算`,
			mode: "exclude",
			from: "experience",
			where: "e.company ilike :c and e.months = :m",
			params: { c: `%${company}%`, m: months },
		}) satisfies QueryCondition;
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
		const loose: QueryCondition = { ...atJiachen, where: "e.company ilike :c" };
		assert.deepEqual(await selected(loose), await selected(atJiachen));
		assert.deepEqual(await selected(highTwice), ["R1", "R4", "R6"]);
	});

	test("试跑的人数就是选中的人数：同一份语句", async () => {
		const longOnes: QueryCondition = {
			id: "long",
			label: "外部累计五年",
			mode: "must",
			from: "experience",
			where: "e.kind = 'external'",
			minMonths: 60,
		};
		const all = query(atJiachen, noIntern, longOnes, highTwice);
		const [tried, lists] = await Promise.all([
			probe(all, task),
			selection(all),
		]);
		assert.deepEqual(
			tried.conditions.map((c) => c.people),
			lists.map((l) => (l.selected ? people(l.selected).length : null)),
		);
		assert.deepEqual(people(lists[2]?.selected ?? []), ["E1", "E3"]);
		assert.equal(lists[2]?.selected?.length, 3, "累计够了的人的每一段");
	});
});
