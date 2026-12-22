import assert from "node:assert/strict";
import { after, test } from "node:test";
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

test("条件宽到列不出名单：步数用完时不当成理解好的发布，原样再交才照发", {
	timeout: 40_000,
}, async () => {
	await seed([
		{
			personId: "C1",
			name: "合成经历很多",
			segments: [
				{ kind: "external", title: "工程师", company: "合成部门", months: 12 },
			],
		},
	]);
	await db.execute(sql`with added as (
		insert into experience (source_id, person_id, kind, start_date, title, company, months)
		select ${sql.raw(hrisSourceOf("'C1'"))}, 'C1', 'external', date '1000-01-01' + n, '工程师', '合成部门', 1
		from generate_series(1, ${FACT_MAX}) n returning id)
		insert into experience_phrase (experience_id, route, phrase_id)
		select a.id, 'title', p.id from added a cross join phrase p where p.text = '工程师'`);
	// 批量写入后刷新统计信息，避免 RLS 策略下执行计划退化。
	await db.execute(sql`analyze person,experience,experience_phrase`);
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
	assert.ok(settled && "result" in settled);
});
