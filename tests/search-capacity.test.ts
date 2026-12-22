import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";
import { sql } from "drizzle-orm";
import { FACT_MAX } from "#/kernel/search/weights";
import {
	agentOn,
	type Checked,
	drafted,
	hrisSourceOf,
	openSearch,
	seed,
	setup,
	table,
} from "./fixture";

const teardown = await setup();
after(teardown);
const { db } = await import("#/platform/db");
const { search } = await import("#/capabilities/search/search");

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
				{ about: "experience", mode: "must", what: ["工程师"] },
				{ about: "experience", mode: "exclude", company: ["排除部门"] },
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

	// 同一批经历不加排除就列不出名单：步数用完时不能把它当成理解好的条件悄悄发布。
	const agent = await agentOn(await openSearch());
	const broad = table(drafted("工程师"));
	const first = await agent.call<Checked>("submit", broad);
	assert.equal(first.passed, false);
	assert.match(first.problems?.join() ?? "", /找出的经历太多/);
	const unsettled = agent.answer();
	assert.ok(unsettled && "error" in unsettled);
	assert.match(unsettled.error, /找出的经历太多/);
	assert.deepEqual(await agent.call("submit", broad), { passed: true });
	const settled = agent.answer();
	assert.ok(settled && "result" in settled, "原样再交是确认要这么宽，照发");
});

test("加分门槛支持超过单语句参数上限的人员候选", capacity, async () => {
	await bulkEmployees(1, "合成大学");
	await db.execute(sql`insert into experience (source_id, person_id, kind, start_date, department, months)
		values (${HRIS("'S00002'")}, 'S00002', 'internal', date '2000-01-01', '合成偏好部门', 12)`);
	await analyze();
	const required = {
		about: "person",
		mode: "must",
		field: "school",
		values: ["合成大学"],
	} as const;
	const baseline = await search({ conditions: [required] }, null);
	assert.equal(baseline.total, 66000);
	assert.equal(baseline.results[0]?.person.personId, "S00001");
	const boosted = await search(
		{
			conditions: [
				required,
				{
					about: "person",
					mode: "boost",
					field: "education",
					values: ["硕士"],
				},
			],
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
				{ about: "experience", mode: "boost", department: ["合成偏好部门"] },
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
	const required = {
		about: "experience",
		mode: "must",
		what: ["工程师"],
	} as const;
	const baseline = await search({ conditions: [required] }, null);
	assert.equal(baseline.total, 66000);
	assert.equal(baseline.results[0]?.person.personId, "S00001");
	const boosted = await search(
		{
			conditions: [
				required,
				{
					about: "person",
					mode: "boost",
					field: "education",
					values: ["硕士"],
				},
			],
		},
		null,
	);
	assert.equal(boosted.total, baseline.total);
	assert.equal(boosted.empty, null);
	assert.equal(boosted.results[0]?.person.personId, "S00002");
	assert.equal(boosted.results[1]?.person.personId, "S00004");
	assert.deepEqual(boosted.facets, baseline.facets);
});
