import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { parseQuery } from "#/capabilities/search/query-syntax";
import { lately, sleeper } from "./conditions";
import {
	agentOn,
	type Checked,
	conclude,
	drafted,
	openSearch,
	seed,
	seedCompanies,
	seedStream,
	setup,
	type Tried,
	table,
} from "./fixture";

const teardown = await setup();
after(teardown);

// 跨用例共享同一搜索任务以复用 before 中预置的判定结论
const SEARCH = await openSearch();
const { findPhrases, lookupNames, vocabulary } = await import(
	"#/capabilities/search/search"
);
const { companyFacts, discover } = await import(
	"#/capabilities/search/discover"
);

before(async () => {
	const { db } = await import("#/platform/db");
	const { term } = await import("#/platform/db/schema");
	const external = (company: string, skills: string[]) => ({
		kind: "external" as const,
		months: 24,
		company,
		extracted: { skills },
	});
	await seed([
		...Array.from({ length: 6 }, (_, i) => ({
			personId: `A${i}`,
			name: `甲${i}`,
			segments: [external("星河科技", ["推荐系统"])],
		})),
		...Array.from({ length: 2 }, (_, i) => ({
			personId: `B${i}`,
			name: `乙${i}`,
			segments: [external("星河小厂", ["个性化推荐"])],
		})),
		{
			personId: "C0",
			name: "丙",
			segments: [
				{
					months: 12,
					department: "推荐中台",
					departmentPath: "星河事业部/推荐中台",
					description: "推荐召回",
				},
			],
		},
		...Array.from({ length: 2 }, (_, i) => ({
			personId: `G${i}`,
			name: `庚${i}`,
			segments: [
				{
					months: 12,
					department: "仓储中台",
					departmentPath: "星河事业部/仓储中台",
				},
			],
		})),
		...Array.from({ length: 2 }, (_, i) => ({
			personId: `E${i}`,
			name: `戊${i}`,
			segments: [external("星图工作室", ["星图测绘"])],
		})),
		...Array.from({ length: 40 }, (_, i) => ({
			personId: `D${i}`,
			name: `丁${i}`,
			school: "银河学院",
			segments: [external("考古研究所", ["考古"])],
		})),
		...Array.from({ length: 5 }, (_, i) => ({
			personId: `F${i}`,
			name: `己${i}`,
			segments: [external("测年实验室", ["碳十四测年"])],
		})),
	]);
	await seedCompanies(
		{ "消费/零售": null, 外卖: "消费/零售", 物流: null, 即时配送: "物流" },
		[
			{
				name: "星河科技",
				group: "星河集团",
				industries: ["外卖", "消费/零售", "物流"],
				mainIndustries: ["外卖", "消费/零售"],
				circles: ["某组合"],
			},
			{
				name: "星河小厂",
				group: "星河集团",
				industries: ["即时配送", "物流"],
				mainIndustries: ["即时配送", "物流"],
			},
		],
	);
	const reviewedAt = new Date();
	await db.insert(term).values([
		{ word: "推荐系统", canonical: "推荐系统", reviewedAt },
		{ word: "个性化推荐", canonical: "推荐系统", reviewedAt },
	]);
	const numbered = (prefix: string, n: number) =>
		Array.from({ length: n }, (_, i) => `${prefix}${i}`);
	await conclude(SEARCH, "符合：推荐", true, [
		...numbered("A", 6),
		...numbered("B", 2),
	]);
	await conclude(SEARCH, "符合：推荐", false, ["C0"]);
	await conclude(SEARCH, "符合：考古", true, numbered("D", 40));
});

describe("捞说法", () => {
	test("每条正则捞到多少种说法、多少人，写的人多的在前；不带词表里的其他写法，原文与部门、公司名里的另计人数", async () => {
		assert.deepEqual(await findPhrases("all", ["推荐", "个性化", "量子炼金"]), [
			{
				pattern: "推荐",
				phrases: 2,
				people: 8,
				descriptionPeople: 1,
				placePeople: 1,
				top: [
					{ name: "推荐系统", people: 6 },
					{ name: "个性化推荐", people: 2 },
				],
			},
			{
				pattern: "个性化",
				phrases: 1,
				people: 2,
				descriptionPeople: 0,
				placePeople: 0,
				top: [{ name: "个性化推荐", people: 2 }],
			},
			{
				pattern: "量子炼金",
				phrases: 0,
				people: 0,
				descriptionPeople: 0,
				placePeople: 0,
				top: [],
			},
		]);
	});

	test("正则写不对的给出原因，别的照捞", async () => {
		const [broken, fine] = await findPhrases("all", ["推荐(", "考古"]);
		assert.ok(broken && "problem" in broken && !("people" in broken));
		assert.match(broken.problem, /^正则写不对/);
		assert.ok(fine && "people" in fine);
		assert.equal(fine.people, 40);
		const { call, steps } = await agentOn(SEARCH);
		await call("find", { patterns: ["推荐("] });
		assert.deepEqual(
			steps.map((step) => step.tool === "find" && step.found),
			[[{ problem: true }]],
			"步里记下没查成，不带正则",
		);
	});
});

describe("看目录", () => {
	test("公司只匹配外部的公司名，部门只匹配公司内的部门名和路径，各给匹配到的写法和人数", async () => {
		const [company] = await lookupNames("all", "company", ["星河"]);
		assert.deepEqual(company, {
			query: "星河",
			people: 8,
			values: [
				{ name: "星河科技", people: 6 },
				{ name: "星河小厂", people: 2 },
			],
		});
		const [department] = await lookupNames("all", "department", ["星河"]);
		assert.deepEqual(
			department,
			{ query: "星河", people: 3, values: [{ name: "仓储中台", people: 2 }] },
			"路径里含「星河事业部」的给末级部门名；只有一个人的「推荐中台」只计人数",
		);
		const { pool } = await import("#/platform/db");
		await seed([
			{
				personId: "NULL-DEPT-1",
				name: "合成无末级甲",
				segments: [{ months: 12, departmentPath: "空末级事业部/一组" }],
			},
			{
				personId: "NULL-DEPT-2",
				name: "合成无末级乙",
				segments: [{ months: 12, departmentPath: "空末级事业部/一组" }],
			},
		]);
		try {
			const [pathOnly] = await lookupNames("all", "department", [
				"空末级事业部",
			]);
			assert.deepEqual(
				pathOnly,
				{ query: "空末级事业部", people: 2, values: [] },
				"只有部门路径没有末级部门名时，人数照算，values 里不出 null",
			);
		} finally {
			await pool.query(
				"delete from person where person_id in ('NULL-DEPT-1', 'NULL-DEPT-2')",
			);
		}
	});

	test("学校名按包含匹配；匹配不到的是 0", async () => {
		const found = await lookupNames("all", "school", ["银河", "北辰大学"]);
		assert.deepEqual(found, [
			{
				query: "银河",
				people: 40,
				values: [{ name: "银河学院", people: 40 }],
			},
			{ query: "北辰大学", people: 0, values: [] },
		]);
	});

	test("名字列按包含匹配，和查名字是同一份；有限取值的列和提示词里预先给的是同一份", async () => {
		assert.deepEqual(
			await discover("all", {
				relation: "person",
				column: "school",
				match: ["银河"],
			}),
			{
				kind: "names",
				subject: "学校",
				found: await lookupNames("all", "school", ["银河"]),
			},
		);
		const vocab = await vocabulary("all");
		const values = await discover("all", {
			relation: "experience",
			column: "company_tag",
		});
		assert.deepEqual(values, {
			kind: "values",
			subject: "公司档",
			...vocab.companyTag,
		});
	});

	test("行业是数组列：每个取值各数各的人，上级行业数进它下面的每个细分", async () => {
		const byName = async (column: string) => {
			const found = await discover("all", { relation: "experience", column });
			if (found.kind !== "values") throw new Error("该是一列取值");
			return Object.fromEntries(found.values.map((v) => [v.name, v.people]));
		};
		assert.deepEqual(await byName("main_industries"), {
			"消费/零售": 6,
			外卖: 6,
			物流: 2,
			即时配送: 2,
		});
		assert.deepEqual(await byName("industries"), {
			"消费/零售": 6,
			外卖: 6,
			物流: 8,
			即时配送: 2,
		});
		assert.deepEqual(await byName("company_circles"), { 某组合: 6 });
	});

	test("提示词里预先给的公司概况：行业按树排，带两种人数和认出公司的段数", async () => {
		const facts = await companyFacts("all");
		assert.deepEqual(facts.industries, [
			{ name: "物流", parent: null, main: 2, any: 8 },
			{ name: "即时配送", parent: "物流", main: 2, any: 2 },
			{ name: "消费/零售", parent: null, main: 6, any: 6 },
			{ name: "外卖", parent: "消费/零售", main: 6, any: 6 },
		]);
		assert.deepEqual(facts.circles, {
			values: [{ name: "某组合", people: 6 }],
			suppressed: 0,
		});
		assert.deepEqual(
			[facts.segments, facts.recognized, facts.labelled],
			[55, 8, 8],
		);
	});

	test("总览给出各关系的行数，不给人", async () => {
		const overview = await discover("all", {});
		assert.equal(overview.kind, "overview");
		if (overview.kind !== "overview") return;
		assert.deepEqual(
			overview.relations.map((r) => r.name),
			[
				"person",
				"experience",
				"education",
				"rating",
				"status",
				"scale",
				"touch",
				"interview",
				"interview_round",
			],
		);
		assert.doesNotMatch(JSON.stringify(overview), /甲|乙|A0|星河科技/);
		const { withCorpusSnapshot } = await import("#/platform/db/snapshot");
		const { catalogSchema } = await import("#/platform/db/catalog-schema");
		const { sql } = await import("drizzle-orm");
		for (const r of overview.relations) {
			const { rows } = await withCorpusSnapshot("all", (store) =>
				store.execute<{ n: number }>(
					sql`select count(*)::int as n from ${sql.identifier(catalogSchema())}.${sql.identifier(r.name)}`,
				),
			);
			assert.equal(r.rows, rows[0]?.n, r.name);
		}
		const rows = Object.fromEntries(
			overview.relations.map((r) => [r.name, r.rows]),
		);
		assert.ok(
			(rows.person ?? 0) > 0 && (rows.scale ?? 0) > 0,
			JSON.stringify(rows),
		);
	});

	test("问不了的给一句原因：岗位名不列取值，评级的档要说是哪条流", async () => {
		assert.equal(
			(await discover("all", { relation: "experience", column: "title" })).kind,
			"problem",
		);
		assert.equal(
			(await discover("all", { relation: "rating", column: "value" })).kind,
			"problem",
		);
		assert.equal(
			(await discover("all", { relation: "person" })).kind,
			"problem",
		);
	});

	test("记录流的档按档高排，标题写流的名字；没有这条流给一句原因", async () => {
		const { pool } = await import("#/platform/db");
		await seedStream({
			stream: "perf",
			kind: "rating",
			label: "绩效",
			period: "半年",
			scale: ["B", "A"],
			records: ["A0", "A1", "A2"].map((personId, i) => ({
				personId,
				periodStart: "2025-01-01",
				periodEnd: "2025-06-30",
				value: i === 0 ? "B" : "A",
			})),
		});
		try {
			assert.deepEqual(
				await discover("all", {
					relation: "rating",
					column: "value",
					stream: "perf",
				}),
				{
					kind: "values",
					subject: "绩效的档",
					values: [
						{ name: "B", people: 1 },
						{ name: "A", people: 2 },
					],
					suppressed: 0,
				},
			);
			assert.equal(
				(
					await discover("all", {
						relation: "rating",
						column: "value",
						stream: "x",
					})
				).kind,
				"problem",
			);
		} finally {
			await pool.query("delete from record_stream");
		}
	});
	test("状态流的取值和评级流走同一条路：只列多人共有的取值，总览里也带上", async () => {
		const { pool } = await import("#/platform/db");
		await seedStream({
			stream: "hipo",
			kind: "status",
			label: "高潜",
			records: ["A0", "A1", "A2", "A3", "A4", "A5"].map((personId, i) => ({
				personId,
				periodStart: "2025-01-01",
				value: i === 0 ? "单人状态" : i < 3 ? "观察" : "高潜",
			})),
		});
		try {
			assert.deepEqual(
				await discover("all", {
					relation: "status",
					column: "value",
					stream: "hipo",
				}),
				{
					kind: "values",
					subject: "高潜的状态",
					values: [
						{ name: "高潜", people: 3 },
						{ name: "观察", people: 2 },
					],
					suppressed: 1,
				},
			);
			assert.equal(
				(await discover("all", { relation: "status", column: "value" })).kind,
				"problem",
				"不写是哪条流，问不了",
			);
			const overview = await discover("all", {});
			assert.equal(overview.kind, "overview");
			if (overview.kind !== "overview") return;
			assert.deepEqual(
				overview.streams.map((s) => [s.stream, s.values, s.suppressed]),
				[["hipo", ["高潜", "观察"], 1]],
			);
		} finally {
			await pool.query("delete from record_stream");
		}
	});
});

/** 关键词与命令行写的条件没有判据：只看字面。 */
function unjudged({ seek, ...rest }: ReturnType<typeof drafted>[number]) {
	return { ...rest, ...(seek && { seek: { patterns: seek.patterns } }) };
}

describe("试跑", () => {
	test("没写判据的条件字面对得上就算；每条单独数人，整份数人，加分的不缩小名单", async () => {
		const { call } = await agentOn(SEARCH);
		const result = await call<Tried>("probe", {
			conditions: drafted("推荐, +company:星河").map(unjudged),
		});
		assert.deepEqual(
			result.conditions.map((c) => c.people),
			[9, 8],
		);
		assert.equal(result.total, 9);
	});

	test("写了判据的条件：核验不影响试跑人数", async () => {
		const { call } = await agentOn(SEARCH);
		const result = await call<Tried>("probe", {
			conditions: drafted("推荐, +company:星河"),
		});
		assert.deepEqual(
			result.conditions.map((c) => c.people),
			[9, 8],
		);
		assert.equal(result.total, 9);
	});

	test("还没读过的经历：people 照数字面对得上的人，完整计入名单", async () => {
		const { call } = await agentOn(SEARCH);
		const [fresh] = drafted("推荐");
		const result = await call<Tried>("probe", {
			conditions: [
				{
					...fresh,
					seek: { ...fresh?.seek, criterion: "本人做过推荐，还没人看过" },
				},
			],
		});
		assert.deepEqual(
			result.conditions.map((c) => c.people),
			[9],
		);
		assert.equal(result.total, 9);
	});

	test("按行业、按集团找：主营和涉足人数不同；「不要某行业来的」是排除的经历", async () => {
		const { call } = await agentOn(SEARCH);
		const inIndustry = (label: string, column: string, value: string) => ({
			label,
			mode: "boost",
			from: "experience",
			where: `:v = any(e.${column})`,
			params: { v: value },
		});
		const result = await call<Tried>("probe", {
			conditions: [
				inIndustry("主营物流", "main_industries", "物流"),
				inIndustry("做物流", "industries", "物流"),
				inIndustry("主营消费零售", "main_industries", "消费/零售"),
				{
					label: "星河集团旗下",
					mode: "boost",
					from: "experience",
					where: "e.company_group = :g",
					params: { g: "星河集团" },
				},
				{
					label: "在主营外卖的公司待过",
					mode: "exclude",
					from: "experience",
					where: ":v = any(e.main_industries)",
					params: { v: "外卖" },
				},
			],
		});
		assert.deepEqual(
			result.conditions.map((c) => c.problem ?? c.people),
			[2, 8, 6, 8, 6],
		);
		assert.equal(result.total, 52);
	});

	test("写错的那一条给出原因，别的照数；整份不数", async () => {
		const { call } = await agentOn(SEARCH);
		const result = await call<Tried>("probe", {
			conditions: [
				...drafted("推荐"),
				{
					label: "按工号找",
					mode: "must",
					from: "person",
					where: "p.person_id = 'A0'",
				},
			],
		});
		assert.equal(result.conditions[0]?.people, 9);
		assert.match(result.conditions[1]?.problem ?? "", /person_id/);
		assert.ok(!("total" in result));
	});

	test("执行时才报的错不把取值带回给模型", async () => {
		const { call } = await agentOn(SEARCH);
		const result = await call<Tried>("probe", {
			conditions: [
				{
					label: "公司名写坏了",
					mode: "must",
					from: "experience",
					where: "e.company ~ :c",
					params: { c: "星河(" },
				},
			],
		});
		const problem = result.conditions[0]?.problem ?? "";
		assert.match(problem, /2201B/);
		assert.doesNotMatch(problem, /星河|考古|测年/);
	});

	test("人读不懂的写法不收，说清楚改成什么", async () => {
		const { call } = await agentOn(SEARCH);
		const result = await call<Tried>("probe", {
			conditions: [
				{
					label: "岗位名很长",
					mode: "must",
					from: "experience",
					where: "length(e.title) > 4",
				},
			],
		});
		assert.equal(result.conditions[0]?.people, undefined);
		assert.match(result.conditions[0]?.problem ?? "", /length/);
	});
});

/** 每条都差一点：形状不对的，超过条数的。 */
const misshapen = (one: ReturnType<typeof drafted>[number]) => [
	one,
	{ ...one, label: "时长不对", minMonths: 0 },
	{ ...one, label: "正则太长", seek: { patterns: ["算".repeat(121)] } },
	{ label: "不要本科", mode: "exclude", from: "person", where: "true" },
];

describe("提交搜索条件", () => {
	test("没有问题的条件直接通过，这一轮到此结束", async () => {
		const agent = await agentOn(SEARCH);
		assert.equal(agent.passed(), false);
		assert.deepEqual(await agent.call("submit", table(drafted("推荐"))), {
			passed: true,
		});
		assert.equal(agent.passed(), true);
		const answer = agent.answer();
		assert.ok(answer && "result" in answer);
		assert.deepEqual(
			answer.result.spec.conditions.map((c) => c.label),
			drafted("推荐").map((c) => c.label),
			"跑得通的全部录取",
		);
	});

	test("找不到人的经历、匹配不到的名字不通过；原样再提交就通过：没有这样的人也是一个结果", async () => {
		const agent = await agentOn(SEARCH);
		const submitted = table(drafted("量子炼金, +company:北辰"));
		const first = await agent.call<Checked>("submit", submitted);
		assert.equal(first.passed, false);
		assert.equal(first.problems?.length, 2, first.problems?.join("\n") ?? "");
		const problems = first.problems?.join("\n") ?? "";
		assert.match(problems, /量子炼金/);
		assert.match(problems, /北辰/);
		assert.equal(agent.passed(), false);
		const answer = agent.answer();
		assert.ok(answer && "result" in answer);
		assert.equal(
			answer.result.spec.conditions.length,
			2,
			"合法零匹配可在次数用完时交回完整条件",
		);
		assert.deepEqual(await agent.call("submit", submitted), { passed: true });
	});

	test("写不对、跑不了的 SQL 原样再提交也不通过；同一份里找不到人的那条不再提", async () => {
		const agent = await agentOn(SEARCH);
		const [unfound] = drafted("量子炼金");
		const submitted = table([
			unfound,
			{
				label: "学历很高",
				mode: "must",
				from: "person",
				where: "p.education_rank >= (select max(x.rank) from scale)",
			},
			sleeper,
		]);
		const first = await agent.call<Checked>("submit", submitted);
		assert.equal(first.problems?.length, 3, first.problems?.join("\n") ?? "");
		for (const _ of [1, 2]) {
			const again = await agent.call<Checked>("submit", submitted);
			assert.equal(again.passed, false);
			const problems = again.problems?.join("\n") ?? "";
			assert.match(problems, /学历很高.*原样再提交也不收/);
			assert.match(problems, /睡一会儿.*pg_sleep/);
			assert.doesNotMatch(problems, /量子炼金/);
			assert.equal(agent.passed(), false);
		}
		const answer = agent.answer();
		assert.ok(answer && "error" in answer, "硬错误不交回删减后的条件");
		assert.match(answer.error, /学历很高/);
		assert.match(answer.error, /睡一会儿/);
		const { steps } = agent;
		assert.equal(steps.length, 3, "没通过的提交每次记一步");
		assert.deepEqual(steps[0], {
			at: steps[0]?.at,
			tool: "submit",
			issues: [
				{ kind: "unrunnable", subject: "学历很高" },
				{ kind: "unrunnable", subject: "睡一会儿" },
				{ kind: "unfound", subject: "量子炼金" },
			],
		});
		assert.doesNotMatch(JSON.stringify(steps), /pg_sleep|where|label/);
	});

	test("编得过、执行才报错也只交回错误，不提供部分条件和说明", async () => {
		const agent = await agentOn(SEARCH);
		const { parseWhereToPredicate } = await import("#/platform/db/sandbox");
		assert.ok(
			(
				await parseWhereToPredicate(lately.where, lately.params, {
					from: "person",
				})
			).ok,
			"解析时放行：只有真跑才知道跑不了",
		);
		const result = await agent.call<Checked>("submit", {
			conditions: [...drafted("推荐"), lately],
			note: {
				says: "要不要再加上考古？",
				current: "不加",
				options: [{ label: "加上做过考古的", detail: "做过考古的有四十位" }],
			},
		});
		assert.match(
			result.problems?.join() ?? "",
			/最近有过绩效.*原样再提交也不收/,
		);
		const answer = agent.answer();
		assert.ok(answer && "error" in answer);
		assert.match(answer.error, /最近有过绩效/);
	});

	test("写了做过什么却没写判据：原样再提交也不通过", async () => {
		const agent = await agentOn(SEARCH);
		const bare = drafted("推荐").map(unjudged);
		for (const _ of [1, 2]) {
			const result = await agent.call<Checked>("submit", table(bare));
			assert.equal(result.passed, false);
			assert.match(result.problems?.join() ?? "", /推荐.*没写 criterion/);
		}
		const [first] = agent.steps;
		assert.deepEqual(first?.tool === "submit" && first.issues, [
			{ kind: "form", subject: "推荐" },
		]);
	});

	test("上一轮带过来、原样沿用的条件没写判据也收", async () => {
		const base = parseQuery("推荐");
		const kept = await agentOn(SEARCH, base);
		const same = drafted("推荐").map((c) => ({
			...unjudged(c),
			id: base[0]?.id,
		}));
		assert.deepEqual(await kept.call("submit", table(same)), { passed: true });
	});

	test("把没写判据的关键词改成排除，和 HR 在页面上切换得到同一条条件，不用补判据", async () => {
		const { effectivePredicate, withMode } = await import(
			"#/kernel/search/query"
		);
		const { usesHit } = await import("#/kernel/search/predicate");
		const [company, keyword] = parseQuery("company:星河, 推荐");
		assert.ok(company && keyword);
		const agent = await agentOn(SEARCH, [company, keyword]);
		const [kept, word] = drafted("company:星河, 推荐");
		assert.ok(kept && word);
		const written = [
			{ ...kept, id: company.id, label: company.label },
			{
				...unjudged(word),
				id: keyword.id,
				label: keyword.label,
				mode: "exclude" as const,
			},
		];
		assert.deepEqual(await agent.call("submit", table(written)), {
			passed: true,
		});
		const answer = agent.answer();
		assert.ok(answer && "result" in answer);
		const byHand = withMode(keyword, "exclude");
		assert.deepEqual(answer.result.spec.conditions, [company, byHand]);
		assert.ok(usesHit(effectivePredicate(byHand), "route"));
	});

	test("显式写了空 seek 的经历条件不录取，不能变成人人满足的背景条件", async () => {
		const agent = await agentOn(SEARCH);
		const submitted = table([
			{
				label: "做过设备巡检",
				from: "experience",
				mode: "must",
				where: "true",
				seek: { patterns: [], criterion: "" },
			},
		]);
		for (const _ of [1, 2]) {
			const checked = await agent.call<Checked>("submit", submitted);
			assert.equal(checked.passed, false);
			const answer = agent.answer();
			assert.ok(answer && "error" in answer);
		}
	});

	test("形状不对的逐条说清是哪条、差在哪，试跑和提交都一样；原样再提交也不通过", async () => {
		const agent = await agentOn(SEARCH);
		const [one] = drafted("推荐");
		assert.ok(one);
		const conditions = misshapen(one);
		const tried = await agent.call<Tried>("probe", { conditions });
		assert.deepEqual(
			tried.conditions.map((c) => [c.label, c.people]),
			[
				["推荐", 9],
				["时长不对", undefined],
				["正则太长", undefined],
				["不要本科", undefined],
			],
		);
		assert.ok(!("total" in tried));
		const said = [
			/时长不对.*minMonths 写 1 到 600/,
			/正则太长.*最多 120 字/,
			/不要本科.*exclude 只用于 experience/,
		];
		for (const [i, about] of said.entries())
			assert.match(
				`${tried.conditions[i + 1]?.label}：${tried.conditions[i + 1]?.problem}`,
				about,
			);
		for (const _ of [1, 2]) {
			const result = await agent.call<Checked>("submit", table(conditions));
			assert.equal(result.passed, false);
			for (const about of said)
				assert.ok(
					result.problems?.some((line) => about.test(line)),
					String(about),
				);
		}
	});

	test("超过条数上限的逐条退回，不截断；停用的旧条件也占位置，用它的编号改写就不占", async () => {
		const { legacyCondition, withIds } = await import("#/kernel/search/query");
		const base = withIds([legacyCondition({ id: "old", label: "校名很长" })]);
		const agent = await agentOn(SEARCH, base);
		const [one] = drafted("推荐");
		const conditions = Array.from({ length: 12 }, (_, i) => ({
			...one,
			id: undefined as string | undefined,
			label: `推荐 ${i}`,
			params: undefined,
			minMonths: i + 1,
		}));
		const over = await agent.call<Tried>("probe", { conditions });
		assert.match(over.conditions.at(-1)?.problem ?? "", /最多写 11 条/);
		assert.equal(over.conditions.filter((c) => c.problem).length, 1);
		const reworded = conditions.with(0, {
			...conditions[0],
			id: "old",
		} as (typeof conditions)[number]);
		assert.deepEqual(await agent.call("submit", table(reworded)), {
			passed: true,
		});
		const answer = agent.answer();
		assert.ok(answer && "result" in answer);
		const { conditions: now } = answer.result.spec;
		assert.equal(now.length, 12);
		assert.deepEqual([now[0]?.id, now[0]?.off], ["old", undefined]);
	});

	test("标签里有内部用词、条件形状不对：原样再提交也不通过", async () => {
		const agent = await agentOn(SEARCH);
		const [one] = drafted("推荐");
		const submitted = table([
			{ ...one, label: "词表里的推荐" },
			{ label: "资深", mode: "exclude", from: "person", where: "true" },
		]);
		for (const _ of [1, 2]) {
			const result = await agent.call<Checked>("submit", submitted);
			assert.equal(result.passed, false);
			assert.match(result.problems?.join() ?? "", /词表/);
			assert.match(
				result.problems?.join() ?? "",
				/资深.*exclude 只用于 experience/,
			);
		}
	});

	test("人多的条件照样通过：名单多长由 HR 决定", async () => {
		const agent = await agentOn(SEARCH);
		assert.deepEqual(await agent.call("submit", table(drafted("考古"))), {
			passed: true,
		});
	});

	test("这一轮新写的找不到人的条件不通过；上一轮就有的不检查", async () => {
		const fresh = await agentOn(SEARCH);
		const none = await fresh.call<Checked>(
			"submit",
			table(drafted("量子炼金")),
		);
		assert.equal(none.passed, false);
		assert.match(none.problems?.join() ?? "", /量子炼金.*一个人都找不到/);
		const base = parseQuery("量子炼金");
		const kept = await agentOn(SEARCH, base);
		const same = drafted("量子炼金").map(unjudged);
		assert.deepEqual(await kept.call("submit", table(same)), { passed: true });
	});

	test("标签原样显示给 HR：里面有内部用词不通过；记进步骤的不带那条标签", async () => {
		const agent = await agentOn(SEARCH);
		const [one] = drafted("推荐");
		const result = await agent.call<Checked>(
			"submit",
			table([{ ...one, label: "词表里的推荐" }]),
		);
		assert.match(result.problems?.join() ?? "", /词表/);
		assert.deepEqual(
			agent.steps.map((step) => step.tool === "submit" && step.issues),
			[[{ kind: "wording", subject: null }]],
		);
		assert.doesNotMatch(JSON.stringify(agent.steps), /词表/);
	});

	test("说明与选项里的每一句都原样给 HR 看：有内部用词一样不通过", async () => {
		const agent = await agentOn(SEARCH);
		const fine = {
			says: "要不要把做过考古的也带上？",
			current: "只看推荐",
			options: [{ label: "带上做过考古的", detail: "名单会变长" }],
		};
		const cases = [
			{ ...fine, says: "词表里没有这一项" },
			{ ...fine, current: "按条件表找" },
			{ ...fine, options: [{ label: "再查词", detail: "" }] },
			{ ...fine, options: [{ label: "带上考古的", detail: "端点会慢一些" }] },
		];
		for (const note of cases) {
			const result = await agent.call<Checked>("submit", {
				conditions: drafted("推荐"),
				note,
			});
			assert.equal(result.passed, false, JSON.stringify(note));
			assert.match(result.problems?.join() ?? "", /原样显示给 HR/);
		}
		assert.deepEqual(
			agent.steps.map((step) => step.tool === "submit" && step.issues),
			cases.map(() => [{ kind: "wording", subject: null }]),
		);
		assert.deepEqual(
			await agent.call("submit", { conditions: drafted("推荐"), note: fine }),
			{ passed: true },
		);
	});

	test("做过大模型是业务说法，条件名里直接能写；系统自己的词要 HR 先说过才行", async () => {
		const [one] = drafted("推荐");
		const business = await agentOn(SEARCH);
		assert.deepEqual(
			await business.call(
				"submit",
				table([{ ...one, label: "做过推荐大模型" }]),
			),
			{ passed: true },
		);
		const submitted = table([{ ...one, label: "做过报表工具" }]);
		const unsaid = await agentOn(SEARCH);
		assert.equal(
			(await unsaid.call<Checked>("submit", submitted)).passed,
			false,
		);
		const said = await agentOn(SEARCH, [], ["做过报表工具的人"]);
		assert.deepEqual(await said.call("submit", submitted), { passed: true });
	});

	test("同一步里交了两次：一次一次来，第二次对照的是第一次", async () => {
		const agent = await agentOn(SEARCH);
		const submitted = table(drafted("量子炼金"));
		const [first, second] = await Promise.all([
			agent.call<Checked>("submit", submitted),
			agent.call<Checked>("submit", submitted),
		]);
		assert.equal(first.passed, false);
		assert.deepEqual(second, { passed: true }, "原样再交就是确认");
	});

	test("写了回答选项没写现在是按哪种理解找的：告诉模型去补，原样再交也不收；补上就通过", async () => {
		const agent = await agentOn(SEARCH);
		const asking = (current: string | null) => ({
			conditions: drafted("推荐"),
			note: {
				says: "要不要把做过考古的也带上？",
				current,
				options: [{ label: "带上做过考古的", detail: "" }],
			},
		});
		for (const _ of [1, 2]) {
			const unlabeled = await agent.call<Checked>("submit", asking(null));
			assert.equal(unlabeled.passed, false);
			assert.match(unlabeled.problems?.join() ?? "", /current/);
		}
		assert.deepEqual(
			agent.steps.map((step) => step.tool === "submit" && step.issues),
			[[{ kind: "form", subject: null }], [{ kind: "form", subject: null }]],
		);
		assert.deepEqual(await agent.call("submit", asking("只看推荐")), {
			passed: true,
		});
		const answer = agent.answer();
		assert.ok(answer && "result" in answer);
		assert.deepEqual(answer.result.notes?.choices, {
			current: "只看推荐",
			others: [{ label: "带上做过考古的" }],
		});
	});

	test("什么都没写不通过：没有可交回的结果", async () => {
		const agent = await agentOn(SEARCH);
		const empty = await agent.call<Checked>("submit", table([]));
		assert.equal(empty.passed, false);
		const answer = agent.answer();
		assert.ok(answer && "error" in answer);
		assert.match(answer.error, /也没有说明/);
	});
});

test("每查一次记一步，步里只有线程画得出的：说法、写法和人数，没有正则、姓名、工号和没读过的简历原文", async () => {
	const { call, steps } = await agentOn(SEARCH);
	await call("find", { patterns: ["推荐"] });
	await call("discover", {
		relation: "experience",
		column: "company",
		match: ["星河"],
	});
	await call("discover", {
		relation: "experience",
		column: "department",
		match: ["星河"],
	});
	await call("probe", { conditions: drafted("推荐") });
	await call("submit", table(drafted("推荐")));
	assert.deepEqual(
		steps.map(({ at: _at, ...step }) => step),
		[
			{
				tool: "find",
				found: [
					{
						descriptionMatched: true,
						placeMatched: true,
						phrases: 2,
						top: ["推荐系统", "个性化推荐"],
					},
				],
			},
			{
				tool: "discover",
				discovery: {
					kind: "names",
					subject: "公司",
					found: [{ query: "星河", values: ["星河科技", "星河小厂"] }],
				},
			},
			{
				tool: "discover",
				discovery: {
					kind: "names",
					subject: "部门",
					found: [{ query: "星河", values: ["仓储中台"] }],
				},
			},
			{
				tool: "probe",
				probe: {
					conditions: [{ label: "推荐", mode: "must", people: 9 }],
					total: 9,
				},
			},
		],
	);
	assert.doesNotMatch(JSON.stringify(steps), /甲|乙|丙|A0|推荐召回/);
});

test("同一次理解里同样的问题答案相同，同时问两次也一样；每问一次记一步", async () => {
	const { call, steps } = await agentOn(SEARCH);
	const [first, second] = await Promise.all([
		call("find", { patterns: ["推荐", "考古"] }),
		call("find", { patterns: ["考古", " 推荐"] }),
	]);
	const company = {
		relation: "experience",
		column: "company",
		match: ["星河"],
	};
	await call("discover", company);
	await call("discover", {
		relation: "person",
		column: "school",
		match: ["星河"],
	});
	await call("discover", company);
	await call("probe", { conditions: drafted("推荐") });
	await call("probe", { conditions: drafted("推荐") });
	assert.deepEqual(second, first);
	assert.deepEqual(
		steps.map((s) => s.tool),
		["find", "find", "discover", "discover", "discover", "probe", "probe"],
		"步骤也是这一次处理还在的凭据：问了就记，答案是不是现成的都一样",
	);
});

test("同一份条件只改了标签再试跑：回的是新的标签", async () => {
	const { call } = await agentOn(SEARCH);
	const [one] = drafted("推荐");
	await call("probe", { conditions: [one] });
	const renamed = await call<{ conditions: { label: string }[] }>("probe", {
		conditions: [{ ...one, label: "做过推荐" }],
	});
	assert.deepEqual(
		renamed.conditions.map((c) => c.label),
		["做过推荐"],
	);
});

test("同名同内容的一条停用、另一条启用：probe 缓存区分停用状态，不会把启用的折成空条件", async () => {
	const [draft] = drafted("推荐");
	assert.ok(draft);
	const disabled = {
		id: "off-1",
		label: draft.label,
		mode: "must" as const,
		from: "experience" as const,
		seek: draft.seek,
		predicate: { kind: "true" as const },
		off: "user" as const,
	};
	const enabled = {
		...disabled,
		id: "on-1",
		mode: "boost" as const,
		off: undefined,
	};
	const { call } = await agentOn(SEARCH, [disabled, enabled]);
	const first = await call<{ conditions: unknown[]; total: number | null }>(
		"probe",
		{ conditions: [{ ...draft, id: disabled.id }] },
	);
	assert.deepEqual(first.conditions, []);
	const second = await call<{
		conditions: { people: number }[];
		total: number | null;
	}>("probe", {
		conditions: [{ ...draft, id: enabled.id, mode: "must" }],
	});
	assert.equal(second.conditions.length, 1);
	assert.ok((second.conditions[0]?.people ?? 0) > 0);
});

test("编译器只提供目录、短语、试跑和提交", async () => {
	const { tools } = await agentOn(SEARCH);
	assert.deepEqual(Object.keys(tools).sort(), [
		"discover",
		"find",
		"probe",
		"submit",
	]);
});
