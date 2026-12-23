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
	type Tried,
	table,
} from "./fixture";

const teardown = await setup();
after(teardown);

const { db } = await import("#/platform/db");

const heavy = { timeout: 40_000 };

test(
	"条件宽到列不出名单：步数用完也好、原样再交也好，都不当成理解好的发布",
	heavy,
	async () => {
		await seed([
			{
				personId: "C1",
				name: "合成经历很多",
				segments: [
					{
						kind: "external",
						title: "工程师",
						company: "合成部门",
						months: 12,
					},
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
		assert.deepEqual(await agent.call("submit", broad), first);
		const unsettled = agent.answer();
		assert.ok(unsettled && "error" in unsettled);
		assert.match(unsettled.error, /找出的经历太多/);
	},
);

test(
	"经历太多时按这一条现在的写法说怎么收窄：没限定写在哪里的才建议限定，没写正则的只建议用 where",
	heavy,
	async () => {
		const { call } = await agentOn(await openSearch());
		const [broad] = drafted("工程师");
		const adviceFor = async (over: Record<string, unknown>) => {
			const tried = await call<Tried>("probe", {
				conditions: [{ ...broad, ...over }],
			});
			assert.equal(tried.total, null);
			assert.equal(tried.tooBroad?.length, 1);
			return tried.tooBroad?.[0] ?? "";
		};
		assert.match(await adviceFor({}), /先在 where 里加 h\.route in/);
		const onRoutes = await adviceFor({
			where: "h.route in ('role', 'title', 'skill')",
		});
		assert.match(onRoutes, /更具体的说法/);
		assert.doesNotMatch(onRoutes, /h\.route/);
		const byReading = await adviceFor({
			seek: { criterion: "能独当一面", patterns: [] },
		});
		assert.match(byReading, /在 where 里用公司、行业、岗位或时间收窄/);
		assert.doesNotMatch(byReading, /h\.route|更具体的说法/);
	},
);

test(
	"只有人员档案的要求、人太多列不出来：试跑与提交都说清楚，HR 本来就只说了这些时原样再交可以通过",
	heavy,
	async () => {
		const agent = await agentOn(await openSearch());
		const anyone = {
			label: "在人才库里",
			mode: "must",
			from: "person",
			where: "p.school is null or p.school is not null",
		};
		const tried = await agent.call<Tried>("probe", { conditions: [anyone] });
		assert.deepEqual([tried.conditions[0]?.people, tried.total], [1, null]);
		assert.match(tried.tooBroad?.join() ?? "", /^符合条件的人太多/);
		const [first, second] = [
			await agent.call<Checked>("submit", table([anyone])),
			await agent.call<Checked>("submit", table([anyone])),
		];
		assert.equal(first.passed, false);
		assert.match(first.problems?.join() ?? "", /^符合条件的人太多/);
		assert.deepEqual(second, { passed: true });
		const answer = agent.answer();
		assert.ok(answer && "result" in answer);
		assert.deepEqual(
			agent.steps.map((step) =>
				step.tool === "probe"
					? [step.probe.total, step.probe.tooBroad]
					: step.tool === "submit" && step.issues,
			),
			[[null, true], [{ kind: "tooBroad", subject: null }]],
		);
	},
);
