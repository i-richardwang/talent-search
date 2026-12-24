import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";
import { sql } from "drizzle-orm";
import { UI_ORIGIN } from "#/kernel/audit";
import { FACT_MAX } from "#/kernel/search/weights";
import { claim, experience, person } from "./conditions";
import { account, hrisSourceOf, ORG, seed, setup } from "./fixture";
import { listing } from "./listing";

const teardown = await setup();
after(teardown);
const { db } = await import("#/platform/db");
const { findPhrases, search } = listing(
	await import("#/capabilities/search/search"),
);
const { hitsOf } = await import("#/capabilities/search/phrases");
const { linkPhrases, REGISTERED_COLUMNS, registeredLinks } = await import(
	"#/capabilities/corpus/phrases"
);
const { withCorpusSnapshot } = await import("#/platform/db/snapshot");
const { withTransaction } = await import("#/platform/db/transaction");
const { executeQuery } = await import("#/capabilities/executor");
const { searchTalent } = await import("#/capabilities/search/queries");
const { createTurn } = await import("#/capabilities/search/turn-store");
const { readSearchTurn } = await import("#/capabilities/search/turns");
const { actorOf } = await import("#/platform/auth/access");

// 批量写入后刷新统计信息，避免 RLS 策略下执行计划退化。
async function analyze() {
	await db.execute(
		sql`analyze person,profile_source,employment,experience,experience_phrase`,
	);
}

/** 批量造在职员工 S00001…：人、人事资料与任职信息，偶数号硕士、奇数号本科。 */
async function bulkEmployees(from: number, school: string) {
	const ids = sql`select 'S' || lpad(n::text, 5, '0') as person_id, n from generate_series(${from}::int, 66000) n`;
	await db.execute(
		sql`insert into person (person_id, is_employee) select person_id, true from (${ids}) s`,
	);
	await db.execute(sql`insert into profile_source (person_id, source_kind, visibility, org_path, active, captured_day,
			name, school, education_level, education_rank)
		select person_id, 'hris', 'org', '', true, current_date, '合成大候选', ${school}::text,
			case when n % 2 = 0 then '硕士' else '本科' end,
			case when n % 2 = 0 then 4 else 3 end
		from (${ids}) s`);
	await db.execute(sql`insert into employment (person_id, source_id, emp_id)
		select person_id, id, person_id from profile_source where source_kind = 'hris' on conflict do nothing`);
}
const HRIS = (person: string) => sql.raw(hrisSourceOf(person));

beforeEach(async () => {
	await db.execute(sql`truncate person, phrase restart identity cascade`);
});

const capacity = { timeout: 20_000 };

test("被排除的经历不占候选事实额度", capacity, async () => {
	await seed([
		{
			personId: "C1",
			name: "合成被排除",
			segments: [
				{ kind: "external", title: "工程师", company: "排除部门", months: 12 },
			],
		},
		{
			personId: "C2",
			name: "合成有效",
			segments: [
				{ kind: "external", title: "工程师", company: "保留部门", months: 12 },
			],
		},
	]);
	await db.execute(sql`with added as (
		insert into experience (source_id, person_id, kind, start_date, title, company, months)
		select ${HRIS("'C1'")}, 'C1', 'external', date '1000-01-01' + n, '工程师', '排除部门', 1
		from generate_series(1, ${FACT_MAX}) n returning id)
		insert into experience_phrase (experience_id, route, phrase_id)
		select a.id, 'title', p.id from added a cross join phrase p where p.text = '工程师'`);
	await analyze();
	const result = await search(
		{
			conditions: [
				claim("工程师"),
				experience({ mode: "exclude", company: ["排除部门"] }),
			],
		},
		null,
	);
	assert.equal(result.total, 1);
	assert.equal(result.empty, null);
	assert.deepEqual(
		result.results.map((row) => row.person.personId),
		["C2"],
	);
});

test("加分门槛支持超过单语句参数上限的人员候选", capacity, async () => {
	await bulkEmployees(1, "合成大学");
	await db.execute(sql`insert into experience (source_id, person_id, kind, start_date, department, months)
		values (${HRIS("'S00002'")}, 'S00002', 'internal', date '2000-01-01', '合成偏好部门', 12)`);
	await analyze();
	const required = person("school", "合成大学");
	const baseline = await search({ conditions: [required] }, null);
	assert.equal(baseline.total, 66000);
	assert.equal(baseline.results[0]?.person.personId, "S00001");
	const boosted = await search(
		{
			conditions: [required, person("education", "硕士", "boost")],
		},
		null,
	);
	assert.equal(boosted.total, baseline.total);
	assert.equal(boosted.empty, null);
	assert.equal(boosted.results[0]?.person.personId, "S00002");
	assert.equal(boosted.results[1]?.person.personId, "S00004");
	assert.deepEqual(boosted.facets, baseline.facets);
	const background = await search(
		{
			conditions: [
				required,
				experience({ mode: "boost", department: ["合成偏好部门"] }),
			],
		},
		null,
	);
	assert.equal(background.total, baseline.total);
	assert.equal(background.empty, null);
	assert.equal(background.results[0]?.person.personId, "S00002");
	assert.equal(background.results[1]?.person.personId, "S00001");
	assert.deepEqual(background.facets, baseline.facets);
});

test("加分门槛支持超过单语句参数上限的候选经历", capacity, async () => {
	await seed([
		{
			personId: "S00001",
			name: "合成大候选",
			education: "本科",
			segments: [
				{
					kind: "external",
					title: "工程师",
					company: "合成普通公司",
					months: 12,
				},
			],
		},
	]);
	await bulkEmployees(2, "");
	await db.execute(sql`with added as (
		insert into experience (source_id, person_id, kind, start_date, title, company, months)
		select f.id, f.person_id, 'external', date '2000-01-01', '工程师', '合成普通公司', 12
		from profile_source f where f.person_id <> 'S00001' returning id)
		insert into experience_phrase (experience_id, route, phrase_id)
		select a.id, 'title', p.id from added a cross join phrase p where p.text = '工程师'`);
	await analyze();
	const required = claim("工程师");
	const baseline = await search({ conditions: [required] }, null);
	assert.equal(baseline.total, 66000);
	assert.equal(baseline.results[0]?.person.personId, "S00001");
	const boosted = await search(
		{
			conditions: [required, person("education", "硕士", "boost")],
		},
		null,
	);
	assert.equal(boosted.total, baseline.total);
	assert.equal(boosted.empty, null);
	assert.equal(boosted.results[0]?.person.personId, "S00002");
	assert.equal(boosted.results[1]?.person.personId, "S00004");
	assert.deepEqual(boosted.facets, baseline.facets);
});

test(
	"先定下必须项全都碰得上的人，再取经历：一个宽词不会撑爆整次搜索",
	capacity,
	async () => {
		await seed([
			{
				personId: "N1",
				name: "合成两样都有",
				segments: [
					{
						kind: "external",
						title: "工程师",
						company: "星轨科技",
						months: 12,
					},
				],
			},
			{
				personId: "N2",
				name: "合成只有宽词",
				segments: [{ kind: "external", title: "工程师", months: 12 }],
			},
		]);
		await db.execute(sql`with added as (
		insert into experience (source_id, person_id, kind, start_date, title, months)
		select ${HRIS("'N2'")}, 'N2', 'external', date '1000-01-01' + n, '工程师', 1
		from generate_series(1, ${FACT_MAX}) n returning id)
		insert into experience_phrase (experience_id, route, phrase_id)
		select a.id, 'title', p.id from added a cross join phrase p where p.text = '工程师'`);
		await analyze();
		const wide = claim("工程师");
		const narrow = claim("星轨");
		const viewer = await account("capacity-viewer", [ORG]);
		const actor = actorOf(
			{
				id: viewer,
				name: "合成账号",
				username: viewer,
				role: "user",
				poolAccess: "none",
			},
			{ kind: "session" },
		);
		const tooMany = /「工程师」太常见，找到的人太多，列不出名单/;
		await assert.rejects(
			executeQuery(
				searchTalent,
				actor,
				"mcp",
				{ what: ["工程师"] },
				{ zone: "workspace" },
			),
			tooMany,
			"名单出不来时不能报成没有人",
		);
		const { turnId } = await createTurn(
			viewer,
			{ kind: "spec", spec: { conditions: [wide] } },
			UI_ORIGIN,
		);
		const read = await readSearchTurn(actor, turnId, 10);
		assert.ok("problem" in read);
		assert.match(read.problem, tooMany);
		for (const counted of ["total", "people", "unread"])
			assert.ok(!(counted in read), `列不出时不带 ${counted}`);

		const together = await search(
			{ conditions: [narrow, wide, claim("工程师", { mode: "boost" })] },
			null,
		);
		assert.equal(together.empty, null);
		assert.deepEqual(
			together.results.map((r) => r.person.personId),
			["N1"],
		);
		assert.deepEqual(together.facets.kind, [{ value: "external", n: 1 }]);
	},
);

test("几万段互不相同的长简历原文：宽词、混合词与窄可见范围都查得完也查得准", {
	timeout: 60_000,
}, async () => {
	const PEOPLE = 40_000;
	const VISIBLE = 40;
	const MENTIONS = 1_000;
	const narrow = await account("long-text-viewer", ["合成集团>窄区"]);
	await db.execute(sql`
		insert into person (person_id, is_employee)
		select 'L' || lpad(n::text, 5, '0'), true from generate_series(1, ${PEOPLE}::int) n`);
	await db.execute(sql`
		insert into profile_source (person_id, source_kind, visibility, org_path, active, captured_day, name)
		select person_id, 'hris', 'org',
			case when right(person_id, 5)::int <= ${VISIBLE}::int then '合成集团>窄区' else '合成集团>别处' end,
			true, current_date, '合成长文'
		from person`);
	await db.execute(sql`
		insert into employment (person_id, source_id, emp_id)
		select person_id, id, person_id from profile_source`);
	// 每人的原文都不一样，也压不动：四十段散列之间夹着人人都写的宽词，与少数人写的窄词
	await db.execute(sql`
		insert into experience (source_id, person_id, kind, start_date, title, company, months, description)
		select f.id, f.person_id, 'external', date '2000-01-01', '专员', '合成公司', 12,
			'负责日常协作。' || (select string_agg(md5(f.person_id || n), ' ') from generate_series(1, 40) n)
				|| case when right(f.person_id, 5)::int % ${PEOPLE / MENTIONS}::int = 0 then '主导潮汐调度' else '' end
		from profile_source f`);
	await withTransaction(async (client) => {
		const { rows } = await client.query(
			`select ${REGISTERED_COLUMNS.join(",")} from experience`,
		);
		await linkPhrases(client, registeredLinks(rows));
	});
	await analyze();
	await db.execute(sql`analyze phrase, employment`);

	const { rows: stored } = await db.execute<{ text: string }>(
		sql`select text from phrase order by text`,
	);
	assert.deepEqual(
		stored.map((row) => row.text),
		["专员", "合成公司"],
		"几万段原文没有一个字进说法词典",
	);

	const timed = async <T>(label: string, run: () => Promise<T>) => {
		const started = performance.now();
		const value = await run();
		console.info(`${label}：${Math.round(performance.now() - started)} 毫秒`);
		return value;
	};
	const scopes = [
		["看得到全部", "all", PEOPLE, MENTIONS],
		["只看得到 40 人", { account: narrow }, VISIBLE, 1],
	] as const;
	for (const [label, scope, everyone, few] of scopes) {
		const hits = (patterns: string[]) =>
			withCorpusSnapshot(scope, async (store) => {
				const matched = await hitsOf(store, { patterns });
				assert.ok("value" in matched, JSON.stringify(matched));
				return {
					people: matched.value.ids.split(",").length,
					routes: new Set(matched.value.routes.slice(1, -1).split(",")),
				};
			});
		assert.deepEqual(await timed(`${label}，宽词`, () => hits(["日常协作"])), {
			people: everyone,
			routes: new Set(["description"]),
		});
		assert.deepEqual(await timed(`${label}，窄词`, () => hits(["潮汐调度"])), {
			people: few,
			routes: new Set(["description"]),
		});
		assert.deepEqual(
			await timed(`${label}，登记与原文混合`, () =>
				hits(["合成公司", "潮汐.*调度"]),
			),
			{
				people: everyone + few,
				routes: new Set(["company", "description"]),
			},
		);
		const [found] = await timed(`${label}，试查宽词`, () =>
			findPhrases(scope, ["日常协作"]),
		);
		assert.ok(found && "people" in found, JSON.stringify(found));
		assert.equal(found.descriptionPeople, everyone);
	}
	const total = async (word: string) =>
		(await search({ conditions: [claim(word)] }, null)).total;
	assert.equal(
		await timed("整次搜索，窄词", () => total("潮汐调度")),
		MENTIONS,
	);
	assert.equal(await timed("整次搜索，宽词", () => total("日常协作")), PEOPLE);
});
