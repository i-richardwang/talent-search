import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { type SQL, sql } from "drizzle-orm";
import { UI_ORIGIN } from "#/kernel/audit";
import type { Route } from "#/kernel/experience";
import {
	conditionsOfKeywords,
	type Keywords,
	NO_KEYWORDS,
	splitKeywords,
} from "#/kernel/search/keywords";
import type { Predicate } from "#/kernel/search/predicate";
import type { SearchSpec } from "#/kernel/search/query";
import type { RankedResult } from "#/kernel/search/result";
import type { PatternFinding } from "#/kernel/search/trace";
import { evidenceField } from "#/routes/s/$turnId/-lib/evidence";
import { claim, experience } from "./conditions";
import {
	account,
	agentOn,
	judged,
	ORG,
	openSearch,
	type Seed,
	seed,
	seedCompanies,
	setup,
} from "./fixture";
import { listing } from "./listing";

const teardown = await setup();
after(teardown);

const { pool } = await import("#/platform/db");
const { withCorpusSnapshot } = await import("#/platform/db/snapshot");
const { withTransaction } = await import("#/platform/db/transaction");
const { execute, personMatch, probe } = listing(
	await import("#/capabilities/search/execute"),
);
const { hitsOf } = await import("#/capabilities/search/phrases");
const { findPhrases, lookupNames, suggest } = await import(
	"#/capabilities/search/search"
);
const { searchTalent } = await import("#/capabilities/search/queries");
const { executeQuery } = await import("#/capabilities/executor");
const { actorOf } = await import("#/platform/auth/access");
const { createTurn } = await import("#/capabilities/search/turn-store");
const { readSegments, segmentTexts } = await import(
	"#/capabilities/search/judged"
);
const { linkPhrases, REGISTERED_COLUMNS, registeredLinks, skillLinks } =
	await import("#/capabilities/corpus/phrases");
type RegisteredRow = import("#/capabilities/corpus/phrases").RegisteredRow;
type ExtractionResult =
	import("#/capabilities/corpus/extract").ExtractionResult;

type Store = import("#/platform/db/snapshot").DbExecutor;
type Scope = import("#/platform/db/snapshot").Scope;

/** 照常执行，同时把每条语句和它取回的行交给 seen。 */
const watched = (store: Store, seen: (query: SQL, rows: unknown[]) => void) =>
	new Proxy(store, {
		get(target, key, receiver) {
			if (key !== "execute") return Reflect.get(target, key, receiver);
			return async (query: SQL) => {
				const out = await target.execute(query);
				seen(query, out.rows ?? []);
				return out;
			};
		},
	});

const only = (...patterns: string[]): SearchSpec => ({
	conditions: patterns.map((pattern) => claim(pattern)),
});

async function ranked(spec: SearchSpec): Promise<RankedResult[]> {
	const out = await execute(spec, null, {}, 1_000, "pool");
	assert.ok(out.order === "evidence");
	return out.results;
}

const found = async (spec: SearchSpec) =>
	(await ranked(spec)).map((r) => r.person.personId).sort();

const segment = (over: Seed["segments"][number]) => ({
	kind: "external" as const,
	...over,
});

const rowsOf = async (personId: string) =>
	(
		await pool.query<RegisteredRow>(
			`select ${REGISTERED_COLUMNS.join(",")} from experience where person_id=$1 order by id`,
			[personId],
		)
	).rows;

describe("解析到哪一步都不影响搜不搜得到", () => {
	const STATES: Record<string, ExtractionResult> = {
		还没解析: { status: "skipped" },
		解析成功: {
			status: "done",
			value: { items: [{ text: "供需匹配", engagement: "主导" }] },
		},
		什么都没抽出来: { status: "done", value: { items: [] } },
		解析失败: { status: "failed" },
	};
	const people = Object.keys(STATES).map((state, i) => ({
		state,
		personId: `STATE${i}`,
	}));

	before(async () => {
		await seed(
			people.map(({ personId, state }) => ({
				personId,
				name: state,
				segments: [
					segment({
						months: 12,
						title: "四态岗位",
						company: "四态公司",
						description: "四态原文，负责供需两端",
					}),
					{
						months: 12,
						title: "四态专员",
						seqL1: "四态序列",
						departmentPath: "合成集团>四态部门",
					},
				],
			})),
		);
		for (const { personId, state } of people) {
			const rows = await rowsOf(personId);
			const extraction = STATES[state] as ExtractionResult;
			await withTransaction((client) =>
				linkPhrases(
					client,
					skillLinks(rows.map((row) => ({ row, extraction }))),
				),
			);
		}
	});

	test("登记的每一处文字，四种状态命中的人完全一样", async () => {
		const everyone = people.map((p) => p.personId);
		for (const word of [
			"四态岗位",
			"四态公司",
			"四态原文",
			"四态专员",
			"四态序列",
			"四态部门",
		])
			assert.deepEqual(await found(only(word)), everyone, word);
	});

	test("解析成功只多出技能这一路", async () => {
		assert.deepEqual(await found(only("供需匹配")), ["STATE1"]);
	});
});

describe("命不命中只看这个人写了什么", () => {
	const word = "潮汐调度";

	before(async () => {
		await seed([
			{
				personId: "TIDE",
				name: "合成调度",
				org: "合成北区",
				segments: [
					segment({
						months: 12,
						title: "调度顾问",
						description: `负责${word}`,
						extracted: { skills: ["运力规划"] },
					}),
				],
			},
		]);
	});

	test("库里再多 500 个写了同样字的人，他的命中与依据不变，新来的人也一个不少", async () => {
		const mine = async () =>
			(await ranked(only(word))).find((r) => r.person.personId === "TIDE")
				?.evidence;
		const before = await mine();
		assert.equal(before?.[0]?.route, "description");
		await seed(
			Array.from({ length: 500 }, (_, i) => ({
				personId: `CROWD${i}`,
				name: `合成人群${i}`,
				org: "合成南区",
				segments: [
					segment({ months: 12, title: "专员", description: `参与${word}` }),
				],
			})),
		);
		assert.deepEqual(await mine(), before);
		assert.equal((await found(only(word))).length, 501);
	});

	test("换一个只看得到他的账号，同样搜得到", async () => {
		const viewer = await account("tide-viewer", ["合成北区"]);
		const { turnId } = await createTurn(
			viewer,
			{ kind: "spec", spec: only(word) },
			UI_ORIGIN,
		);
		const out = await execute(only(word), turnId);
		assert.deepEqual(
			out.results.map((r) => r.person.personId),
			["TIDE"],
		);
	});

	test("带判据的条件一样召回全部，等着逐段核验", async () => {
		const out = await execute(
			{ conditions: [judged("调度", [word], "本人做过潮汐调度")] },
			null,
		);
		assert.ok(out.order === "evidence");
		assert.equal(out.unread, 501);
	});
});

describe("核验读得到的字与搜得到的字一一对应", () => {
	const INSIDE = {
		seq_l1: "甲乙序列",
		seq_l2: "丙丁序列",
		seq_l3: "戊己序列",
		title: "庚辛专员",
		department_path: "合成集团>壬癸部门",
	};
	const OUTSIDE = {
		company: "子丑公司",
		title: "寅卯经理",
		description: "辰巳原文",
	};
	const ROUTE_OF: Record<string, Route> = {
		seq_l1: "role",
		seq_l2: "role",
		seq_l3: "role",
		department_path: "department",
		company: "company",
		description: "description",
	};

	before(async () => {
		await seed([
			{
				personId: "TWOWAY",
				name: "合成双射",
				segments: [
					{
						months: 12,
						title: INSIDE.title,
						seqL1: INSIDE.seq_l1,
						seqL2: INSIDE.seq_l2,
						departmentPath: INSIDE.department_path,
						department: "只在部门名里",
					},
					segment({
						months: 12,
						...OUTSIDE,
						extracted: { skills: ["午未技能"] },
					}),
				],
			},
		]);
		// 夹具不写第三级序列，补上之后按现在的规则重连
		await pool.query(
			"update experience set seq_l3=$1 where person_id='TWOWAY' and kind='internal'",
			[INSIDE.seq_l3],
		);
		const [inside] = await rowsOf("TWOWAY");
		assert.ok(inside);
		await withTransaction((client) =>
			linkPhrases(client, registeredLinks([inside])),
		);
	});

	const read = async () => {
		const [inside, outside] = await rowsOf("TWOWAY");
		assert.ok(inside && outside);
		const segments = await withCorpusSnapshot("all", (store) =>
			readSegments(store, [inside.id, outside.id]),
		);
		const texts = await segmentTexts(segments);
		const of = (id: number) => {
			const text = texts.get(id);
			assert.ok(text);
			return text;
		};
		return {
			inside: of(inside.id),
			outside: of(outside.id),
			ids: [inside.id, outside.id],
		};
	};

	test("交给核验的每一项都搜得到，依据指明命中在哪一处", async () => {
		const { inside, outside } = await read();
		const check = async (text: string, word: string, route: Route) => {
			assert.ok(text.includes(word), `核验读得到${word}`);
			const [person] = await ranked(only(word));
			const evidence = person?.evidence[0];
			assert.equal(person?.person.personId, "TWOWAY", word);
			assert.equal(evidence?.route, route, word);
			const { label, value } = evidenceField(evidence as never);
			assert.ok(label);
			if (route === "description") assert.equal(value, null);
			else if (route === "department")
				assert.equal(value, "合成集团 / 壬癸部门 / 只在部门名里");
			else if (route !== "role") assert.ok(value?.includes(word), word);
		};
		for (const [column, word] of Object.entries(INSIDE))
			await check(inside.text, word, ROUTE_OF[column] ?? "role");
		for (const [column, word] of Object.entries(OUTSIDE))
			await check(outside.text, word, ROUTE_OF[column] ?? "title");
		await check(outside.text, "午未技能", "skill");
		await check(inside.text, "只在部门名里", "department");
	});

	test("登记的部门名不在路径里时，照样搜得到、核验读得到", async () => {
		await seed([
			{
				personId: "TEAM",
				name: "合成小组",
				segments: [
					{
						months: 12,
						title: "专员",
						departmentPath: "合成集团>业务中心",
						department: "外卖组",
					},
					{
						months: 12,
						title: "专员",
						departmentPath: "合成集团>到店组",
						department: "到店组",
					},
				],
			},
		]);
		for (const word of ["外卖组", "业务中心>外卖组", "业务中心"]) {
			const [hit, ...rest] = await ranked(only(word));
			assert.equal(hit?.person.personId, "TEAM", word);
			assert.deepEqual(rest, []);
			assert.equal(hit?.evidence[0]?.route, "department");
			assert.equal(
				evidenceField(hit?.evidence[0] as never).value,
				"合成集团 / 业务中心 / 外卖组",
			);
		}
		const ids = (await rowsOf("TEAM")).map((row) => row.id);
		const texts = await segmentTexts(
			await withCorpusSnapshot("all", (store) => readSegments(store, ids)),
		);
		assert.deepEqual(
			ids.map((id) => texts.get(id)?.text.match(/合成集团.*/)?.[0]),
			["合成集团>业务中心>外卖组", "合成集团>到店组"],
		);
	});

	test("搜得到的每一条说法，核验都读得到", async () => {
		const { inside, outside, ids } = await read();
		const { rows } = await pool.query<{ id: number; text: string }>(
			`select ep.experience_id as id, p.text from experience_phrase ep
			 join phrase p on p.id=ep.phrase_id where ep.experience_id=any($1::int[])`,
			[ids],
		);
		assert.ok(rows.length >= 5);
		for (const { id, text } of rows)
			for (const part of text.split("｜"))
				assert.ok(
					(id === ids[0] ? inside : outside).text.includes(part),
					`${part} 不在核验读的文字里`,
				);
	});

	test("任何一处登记文字变了，内容指纹跟着变，旧结论不会套到新文字上", async () => {
		const before = await read();
		for (const [kind, fields, was] of [
			["internal", INSIDE, before.inside],
			["external", OUTSIDE, before.outside],
		] as const)
			for (const [column, word] of Object.entries(fields)) {
				const write = (value: string) =>
					pool.query(
						`update experience set ${column}=$1 where person_id='TWOWAY' and kind=$2`,
						[value, kind],
					);
				await write(`${word}改`);
				const now = (await read())[kind === "internal" ? "inside" : "outside"];
				assert.notEqual(now.content, was.content, column);
				assert.notEqual(now.text, was.text, column);
				await write(word);
			}
	});
});

describe("限定命中来源时逐处判断，不受同一段里更强的命中影响", () => {
	before(async () => {
		await seed([
			{
				personId: "BOTH",
				name: "合成两处都写",
				segments: [
					segment({
						months: 12,
						title: "星轨工程师",
						company: "星轨科技",
						description: "负责星轨平台",
						extracted: { skills: [{ text: "星轨", engagement: "提到" }] },
					}),
				],
			},
			{
				personId: "NAME",
				name: "合成只有公司名",
				segments: [segment({ months: 12, title: "会计", company: "星轨科技" })],
			},
		]);
	});
	const within = async (predicate: Predicate) =>
		Object.fromEntries(
			(
				await ranked({
					conditions: [
						{
							...judged("one", ["星轨"], ""),
							seek: { patterns: ["星轨"] },
							predicate,
						},
					],
				})
			).map((r) => [r.person.personId, r.evidence.map((e) => e.route)]),
		);
	const route = { col: "route", hit: true } as const;

	test("每一处都能单独限定，依据就是那一处", async () => {
		for (const value of ["title", "company", "description", "skill"] as const) {
			const hits = await within({ kind: "compare", ...route, op: "=", value });
			assert.deepEqual(hits.BOTH, [value]);
			assert.deepEqual(
				hits.NAME,
				value === "company" ? ["company"] : undefined,
			);
		}
	});

	test("限定几处时取其中最强的一处；不限定时岗位优先于原文、部门与公司名", async () => {
		assert.deepEqual(
			await within({
				kind: "in",
				...route,
				values: ["description", "company"],
			}),
			{ BOTH: ["description"], NAME: ["company"] },
		);
		assert.deepEqual(
			await within({ kind: "in", ...route, values: ["skill", "description"] }),
			{ BOTH: ["skill"] },
		);
		assert.deepEqual(await within({ kind: "true" }), {
			BOTH: ["title"],
			NAME: ["company"],
		});
	});

	test("投入档同样逐处判断", async () => {
		assert.deepEqual(
			await within({
				kind: "compare",
				col: "engagement",
				hit: true,
				op: "=",
				value: "提到",
			}),
			{ BOTH: ["skill"] },
		);
	});
});

describe("只看一个人时不读别人的文字", () => {
	before(async () => {
		await seed([
			{
				personId: "SOLO",
				name: "合成单人",
				segments: [
					segment({
						months: 12,
						title: "琥珀分析师",
						description: "整理琥珀样本",
						extracted: { skills: ["树脂鉴定"] },
					}),
				],
			},
			{
				personId: "ALIAS",
				name: "合成同义",
				segments: [
					segment({
						months: 12,
						title: "顾问",
						extracted: { skills: ["琥珀检验"] },
					}),
				],
			},
		]);
		await pool.query(
			`insert into term(word,canonical) values ('树脂鉴定','树脂鉴定'),('琥珀检验','树脂鉴定'),('化石判读','树脂鉴定')`,
		);
	});

	type Plan = {
		"Relation Name"?: string;
		Filter?: string;
		Plans?: Plan[];
		"Actual Rows": number;
		"Rows Removed by Filter"?: number;
	};
	const nodes = (plan: Plan): Plan[] => [
		plan,
		...(plan.Plans ?? []).flatMap(nodes),
	];

	test("正则只在他自己的几条说法与原文上执行，不扫别人的", async () => {
		await withCorpusSnapshot("all", async (store) => {
			const asked: SQL[] = [];
			const matched = await hitsOf(
				watched(store, (query) => asked.push(query)),
				{ patterns: ["琥珀"] },
				["SOLO"],
			);
			assert.ok("value" in matched);
			assert.deepEqual(matched.value.routes.slice(1, -1).split(",").sort(), [
				"description",
				"skill",
				"title",
			]);
			const read: number[] = [];
			for (const query of asked) {
				if ((query as { queryChunks?: unknown[] }).queryChunks?.length === 1)
					continue;
				const { rows } = await store.execute<{
					"QUERY PLAN": [{ Plan: Plan }];
				}>(sql`explain (analyze, format json) ${query}`);
				for (const node of nodes(rows[0]?.["QUERY PLAN"][0].Plan as Plan)) {
					if (!node.Filter?.includes("~*")) continue;
					assert.notEqual(node["Relation Name"], "phrase");
					if (node["Relation Name"] !== "term")
						read.push(
							node["Actual Rows"] + (node["Rows Removed by Filter"] ?? 0),
						);
				}
			}
			assert.ok(
				read.length > 0,
				"计划里要找得到跑正则的那一步，否则没有核对到",
			);
			assert.ok(Math.max(...read) <= 3, read.join());
		});
	});

	test("单看这个人与在全部候选人里看他，依据一致；同义词一样展开", async () => {
		for (const spec of [only("琥珀"), only("化石判读"), only("树脂鉴定")]) {
			const all = await ranked(spec);
			assert.deepEqual(
				all.map((r) => r.person.personId).sort(),
				["ALIAS", "SOLO"],
				"没人写过的同义说法也找得到这一组的人",
			);
			for (const { person, evidence } of all) {
				const alone = await withCorpusSnapshot("all", (store) =>
					personMatch(store, spec, {}, person.personId),
				);
				assert.deepEqual(alone?.evidence, evidence);
			}
		}
	});
});

describe("一段经历写在两份资料里：试写法、联想、召回与名单看到的是同一份", () => {
	const PERSON = "COPIES";
	const skill = "玄圃测绘";
	const title = "玄圃顾问";
	const company = "合成玄圃公司";
	let hris = 0;
	let resume = 0;

	before(async () => {
		await seed([
			{
				personId: PERSON,
				name: "合成双份",
				org: "合成北区",
				segments: [segment({ months: 12, title, company })],
			},
		]);
		const [original] = await rowsOf(PERSON);
		assert.ok(original);
		hris = original.id;
		// 简历里一字不差地写着同一段，而且只有简历这一份解析出了技能
		const copied = await pool.query<{ id: number }>(
			`with file as (
				insert into resume_file(sha256,size_bytes) values(repeat('c', 64), 1) returning id
			), source as (
				insert into profile_source(person_id,source_kind,visibility,org_path,active,captured_day,name,
					resume_file_id,filename,parsed,contacts)
				select $1,'pdf_resume','public',null,true,current_date,'合成双份',
					file.id,'合成简历.pdf','{}'::jsonb,'{}'::jsonb from file returning id
			)
			insert into experience(source_id,person_id,kind,start_date,end_date,company,company_meta,title,description,months)
			select source.id,person_id,kind,start_date,end_date,company,company_meta,title,description,months
			from experience, source where experience.id=$2 returning id`,
			[PERSON, hris],
		);
		resume = copied.rows[0]?.id as number;
		const copy = (await rowsOf(PERSON)).find((row) => row.id === resume);
		assert.ok(copy);
		await withTransaction((client) =>
			linkPhrases(client, [
				...registeredLinks([copy]),
				...skillLinks([
					{
						row: copy,
						extraction: {
							status: "done",
							value: { items: [{ text: skill, engagement: "主导" }] },
						},
					},
				]),
			]),
		);
	});

	const seenBy = async (scope: Scope, word: string) => {
		const [finding] = await findPhrases(scope, [word]);
		const listed = await suggest(scope, "what", word);
		const recalled: string[] = [];
		await withCorpusSnapshot(scope, (store) =>
			personMatch(
				watched(store, (_query, rows) => {
					for (const { ids } of rows as { ids?: string }[])
						if (ids && ids !== "{}") recalled.push(ids);
				}),
				only(word),
				{},
				PERSON,
			),
		);
		const out = await execute(only(word), null, {}, 10, "roster", scope);
		assert.ok(out.order === "evidence");
		return {
			试写法: finding && "people" in finding ? finding.people : finding,
			联想: listed.some((s) => s.field === "what" && s.value === word),
			召回: recalled,
			名单: out.results.flatMap((r) => r.evidence.map((e) => e.experienceId)),
		};
	};
	const nowhere = { 试写法: 0, 联想: false, 召回: [], 名单: [] };
	const on = (id: number) => ({
		试写法: 1,
		联想: true,
		召回: [`{${id}}`],
		名单: [id],
	});

	test("两份都看得到时四处都只认最早那一份，另一份上多出来的技能哪里都不露面", async () => {
		assert.deepEqual(await seenBy("all", title), on(hris));
		assert.deepEqual(await seenBy("all", skill), nowhere);
	});

	test("只看得到简历的账号，四处都认简历那一份", async () => {
		const outsider = {
			account: await account("copies-outsider", ["合成南区"]),
		};
		assert.deepEqual(await seenBy(outsider, title), on(resume));
		assert.deepEqual(await seenBy(outsider, skill), on(resume));
	});

	test("按公司名看目录与联想，这个人只数一次", async () => {
		const [named] = await lookupNames("all", "company", [company]);
		assert.equal(named?.people, 1);
		assert.equal((await suggest("all", "company", company)).length, 1);
	});
});

test("写坏的正则明确报错，不当成没有人", async () => {
	const broken: SearchSpec = {
		conditions: [
			{
				...claim("运营"),
				seek: { patterns: ["运营", "优("] },
				label: "坏正则",
			},
		],
	};
	await assert.rejects(execute(broken, null), /坏正则.*优\(.*写不对/s);
	const tried = await probe(broken, await openSearch());
	const [unusable] = tried.conditions;
	assert.ok(unusable && "problem" in unusable);
	assert.match(unusable.problem, /写不对/);
	assert.equal(tried.whole, null);
	const [finding] = await findPhrases("all", ["优("]);
	assert.ok(finding && "problem" in finding);
	assert.match(finding.problem, /写不对/);
	assert.deepEqual(
		Object.keys(finding),
		["pattern", "problem"],
		"没查成时不带一排 0",
	);
});

test("匹配超时明确报错，不当成没有人", async () => {
	const half = "甲乙".repeat(300);
	const { rows } = await pool.query<{ id: number }>(
		"insert into phrase (text) values ($1) returning id",
		[`${half}丙${half.slice(0, -2)}乙乙`],
	);
	try {
		await withCorpusSnapshot("all", async (store) => {
			// 真实时限是 10 秒，这里缩短，只看超时之后怎么说
			const hurried = new Proxy(store, {
				get(target, key, receiver) {
					if (key !== "execute") return Reflect.get(target, key, receiver);
					return async (query: SQL) => {
						const out = await target.execute(query);
						await target.execute(
							sql.raw("set local statement_timeout = '100ms'"),
						);
						return out;
					};
				},
			});
			const matched = await hitsOf(hurried, {
				patterns: ["^(.+)(.+)(.+)丙\\1\\2\\3$"],
			});
			assert.ok("problem" in matched, JSON.stringify(matched));
			assert.match(matched.problem, /跑得太久/);
		});
	} finally {
		await pool.query("delete from phrase where id=$1", [rows[0]?.id]);
	}
});

describe("试写法的结果会发给查询理解：只列能力写法，其余只报人数", () => {
	const word = "云杉";
	const marker = "合成原文隐私标记";

	before(async () => {
		await seed([
			{
				personId: "F1",
				name: "合成一",
				segments: [
					segment({
						months: 12,
						title: "云杉工程师",
						company: "云杉机密公司",
						description: `云杉项目 ${marker}`,
						extracted: { skills: ["云杉建模"] },
					}),
					segment({
						months: 6,
						title: "专员",
						description: `又一段云杉 ${marker}`,
					}),
				],
			},
			{
				personId: "F2",
				name: "合成二",
				segments: [
					{ months: 12, title: "会计", departmentPath: "合成集团>云杉机密部" },
					segment({ months: 12, extracted: { skills: ["云杉建模"] } }),
				],
			},
			{
				personId: "F3",
				name: "合成三",
				org: "合成东区",
				segments: [
					{ months: 12, title: "会计", departmentPath: "合成东区>云杉机密组" },
				],
			},
		]);
	});

	test("人数与正式检索同源，按人去重；原文、部门与公司名不出现在结果里", async () => {
		const { call, steps } = await agentOn(await openSearch());
		const [finding] = await call<PatternFinding[]>("find", {
			patterns: [word],
		});
		assert.deepEqual(finding, {
			pattern: word,
			phrases: 2,
			people: 2,
			descriptionPeople: 1,
			placePeople: 2,
			top: [{ name: "云杉建模", people: 2 }],
		});
		for (const text of [JSON.stringify(finding), JSON.stringify(steps)]) {
			assert.ok(!text.includes(marker));
			assert.ok(!text.includes("机密"));
		}
		assert.deepEqual(await found(only(word)), ["F1", "F2", "F3"]);
	});

	test("只数看得见的人", async () => {
		const viewer = await account("spruce-viewer", ["合成东区"]);
		const [finding] = await findPhrases({ account: viewer }, [word]);
		assert.deepEqual(finding, {
			pattern: word,
			phrases: 0,
			people: 0,
			descriptionPeople: 0,
			placePeople: 1,
			top: [],
		});
	});
});

describe("算法、定价与外卖一起搜", () => {
	const industry = "合成外卖";

	before(async () => {
		await seed([
			{
				personId: "DINE-IN",
				name: "合成内部",
				segments: [
					{
						months: 24,
						title: "定价算法工程师",
						departmentPath: "合成集团>合成外卖事业部>增长组",
					},
				],
			},
			{
				personId: "DINE-CO",
				name: "合成公司名",
				segments: [
					segment({
						months: 24,
						title: "算法工程师",
						company: "闪送合成外卖网络",
						extracted: { skills: ["动态定价"] },
					}),
				],
			},
			{
				personId: "DINE-TEXT",
				name: "合成原文",
				segments: [
					segment({
						months: 24,
						title: "算法工程师",
						company: "合成青禾网络",
						description: "负责合成外卖业务的定价策略",
						extracted: { skills: ["供需建模"] },
					}),
				],
			},
			{
				personId: "DINE-SPLIT",
				name: "合成拼凑",
				segments: [
					segment({ months: 90, title: "算法工程师", company: "合成丙公司" }),
					segment({ months: 90, title: "定价经理", company: "合成丁公司" }),
					segment({ months: 90, title: "合成外卖运营", company: "合成戊公司" }),
				],
			},
			{
				personId: "DINE-NONE",
				name: "合成不沾边",
				segments: [
					segment({
						months: 24,
						title: "定价算法工程师",
						company: "合成己公司",
					}),
				],
			},
		]);
		await seedCompanies({ 合成本地生活: null, 合成外卖: "合成本地生活" }, [
			{
				name: "合成青禾网络",
				mainIndustries: ["合成外卖", "合成本地生活"],
			},
		]);
	});

	const typed = (over: Partial<Keywords>): SearchSpec => ({
		conditions: conditionsOfKeywords({ ...NO_KEYWORDS, ...over }),
	});

	test("业务写在部门、公司名还是原文里都搜得到，同一段里做过三样的排在拼凑的前面", async () => {
		const words = splitKeywords("算法、定价、合成外卖");
		const results = await ranked(typed({ what: words }));
		assert.deepEqual(
			results.map((r) => r.person.personId),
			["DINE-IN", "DINE-CO", "DINE-TEXT", "DINE-SPLIT"],
		);
		const routes = new Map(
			results.map((r) => [
				r.person.personId,
				new Set(r.evidence.map((e) => e.route)),
			]),
		);
		assert.ok(routes.get("DINE-IN")?.has("department"));
		assert.ok(routes.get("DINE-CO")?.has("company"));
		assert.ok(routes.get("DINE-TEXT")?.has("description"));
	});

	test("选「行业」按公司登记的主营行业找，公司名里没有这几个字也算；名字里有却没登记的不算", async () => {
		const spec = typed({ what: ["算法", "定价"], industry: [industry] });
		assert.deepEqual(await found(spec), ["DINE-TEXT"]);
		const { results } = await execute(
			typed({ industry: ["合成本地生活"] }),
			null,
		);
		assert.deepEqual(
			results.map((r) => r.person.personId),
			["DINE-TEXT"],
			"只选上级行业，也含它下面的细分",
		);
	});

	test("助手与外部令牌按关键词搜人：同类满足任一、不同类都要，说得出命中在哪一处", async () => {
		const actor = actorOf(
			{
				id: await account("dine-viewer", [ORG]),
				name: "合成账号",
				username: "dine-viewer",
				role: "user",
				poolAccess: "read",
			},
			{ kind: "session" },
		);
		const ask = (input: Record<string, string[]>) =>
			executeQuery(searchTalent, actor, "mcp", input, { zone: "workspace" });
		const byWord = await ask({ what: ["算法", industry] });
		const routes = Object.fromEntries(
			byWord.people.map((p) => [p.personId, p.evidence.map((e) => e.route)]),
		);
		assert.ok(routes["DINE-IN"]?.includes("department"));
		assert.ok(routes["DINE-CO"]?.includes("company"));
		assert.ok(routes["DINE-TEXT"]?.includes("description"));
		const byIndustry = await ask({
			what: ["算法"],
			industry: [industry, "没有这个行业"],
		});
		assert.equal(byIndustry.total, 1);
		assert.deepEqual(
			byIndustry.people.map((p) => p.personId),
			["DINE-TEXT"],
		);
		assert.equal(
			(await ask({ what: ["算法"], company: ["合成丙", "合成己"] })).total,
			2,
		);
		assert.equal((await ask({ industry: ["没有这个行业"] })).total, 0);
	});

	test("行业不当成经历里写过的字：没人写过的上级行业，按词搜不到人", async () => {
		assert.deepEqual(await found(typed({ what: ["合成本地生活"] })), []);
	});

	test("按词排除只看任职记录、岗位与技能；原文、部门与公司名里带到的人留下", async () => {
		const exclude = experience({ mode: "exclude", what: [industry] });
		const kept = await found({
			conditions: [...typed({ what: ["算法"] }).conditions, exclude],
		});
		for (const id of ["DINE-IN", "DINE-CO", "DINE-TEXT", "DINE-NONE"])
			assert.ok(kept.includes(id), id);
		assert.ok(!kept.includes("DINE-SPLIT"));
	});

	test("含扩展汉字、SQL 字符数未超但 JS UTF-16 长度超限的名称不进联想", async () => {
		const { KEYWORD_RULES } = await import("#/kernel/search/keywords");
		const astral = "𠮷"; // 1 个 Unicode 码点，2 个 UTF-16 码元
		const tooLongTitle = `扩展岗${astral.repeat(12)}`; // 15 码点 <= 24，但 JS 长度 27 > 24
		const tooLongCompany = `扩展厂${astral.repeat(60)}`; // 63 码点 <= 99，但 JS 长度 123 > 99
		assert.ok([...tooLongTitle].length <= KEYWORD_RULES.what.max);
		assert.ok(tooLongTitle.length > KEYWORD_RULES.what.max);
		assert.ok([...tooLongCompany].length <= KEYWORD_RULES.company.max);
		assert.ok(tooLongCompany.length > KEYWORD_RULES.company.max);
		await seed([
			{
				personId: "ASTRAL-1",
				name: "合成扩展字",
				segments: [
					{
						kind: "external",
						months: 12,
						company: tooLongCompany,
						title: tooLongTitle,
					},
				],
			},
		]);
		assert.deepEqual(await suggest("all", "what", "扩展岗"), []);
		assert.deepEqual(await suggest("all", "company", "扩展厂"), []);
	});
});
