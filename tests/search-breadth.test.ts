import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { after, test } from "node:test";
import { sql } from "drizzle-orm";
import { matchesAnywhere } from "#/kernel/search/query";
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
const { execute } = await import("#/capabilities/search/execute");

const heavy = { timeout: 40_000 };

test(
	"HR 的原话就这么宽、经历太多列不出来：说清楚宽在哪里，原样再交可以通过，由名单页请 HR 收窄",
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
		const giving = agent.answer();
		assert.ok(
			giving && "result" in giving,
			"步数用完时照末次提交发布，由名单页说明",
		);
		assert.deepEqual(await agent.call("submit", broad), { passed: true });
		const answer = agent.answer();
		assert.ok(answer && "result" in answer);
		assert.ok(
			answer.result.spec.conditions.every(matchesAnywhere),
			"没有替 HR 限定写在哪一处",
		);
		const outcome = await execute(answer.result.spec, null);
		assert.equal(outcome.order, "unlisted");
		assert.equal(outcome.reason.kind, "overflowEvidence");

		const cli = spawnSync(
			process.execPath,
			["--no-env-file", "scripts/query.ts", "工程师"],
			{ encoding: "utf8", env: process.env },
		);
		assert.match(cli.stdout, /列不出名单.*「工程师」太常见/);
		assert.doesNotMatch(cli.stdout, /命中/);
		assert.equal(cli.status, 1, cli.stderr);

		const offCli = spawnSync(
			process.execPath,
			["--no-env-file", "scripts/query.ts", "~工程师"],
			{ encoding: "utf8", env: process.env },
		);
		assert.match(offCli.stdout, /列不出名单.*搜索条件都已停用/);
		assert.doesNotMatch(offCli.stdout, /命中/);
		assert.equal(offCli.status, 1, offCli.stderr);
	},
);

test(
	"经历太多时只说宽在哪一条，不教模型限定写在哪一处；试跑没有人数可报",
	heavy,
	async () => {
		const { call } = await agentOn(await openSearch());
		const [broad] = drafted("工程师");
		for (const over of [
			{},
			{ where: "h.route in ('role', 'title', 'skill')" },
			{ seek: { criterion: "能独当一面", patterns: [] } },
		]) {
			const tried = await call<Tried>("probe", {
				conditions: [{ ...broad, ...over }],
			});
			assert.ok(!("total" in tried), JSON.stringify(tried));
			assert.equal(tried.tooBroad?.length, 1);
			const [message = ""] = tried.tooBroad ?? [];
			assert.match(message, /不是没有这样的人/);
			assert.match(message, /不要替 HR 加限定/);
			assert.doesNotMatch(message, /route/);
		}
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
		assert.equal(tried.conditions[0]?.people, 1);
		assert.ok(!("total" in tried));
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
