import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { after, before, describe, mock, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import type { ExperienceRow } from "#/capabilities/corpus/pipeline";
import type { TaskOutcome } from "#/kernel/task";
import { account, answerChat, ORG, OWNER, seed, setup } from "./fixture";

const teardown = await setup();
after(teardown);

const { runTask } = await import("#/agents/corpus/tasks");
const { tasksState, taskLog, deriveProgress, setAutomaticDerive } =
	await import("#/capabilities/corpus/tasks");
const { registeredLinks, skillLinks } = await import(
	"#/capabilities/corpus/phrases"
);
const { SYSTEM: EXTRACT_SYSTEM } = await import(
	"#/capabilities/corpus/extract"
);

async function underived() {
	const { done, total } = await deriveProgress();
	return total - done;
}
const { reviewVersion } = await import("#/capabilities/corpus/review-guide");
const { collect } = await import("#/capabilities/corpus/judgment");
const { claimReviewBatch, submitReviewItem } = await import(
	"#/capabilities/corpus/work-queue"
);
const { db, pool } = await import("#/platform/db");
const { abortHeldRuns, requestCancelRun } = await import("#/platform/db/run");
const { withTransaction } = await import("#/platform/db/transaction");

/** 在运行表里占住某一类任务，模拟这一类任务正在别的实例上运行；返回的函数让它结束。 */
async function occupyLane(kind: string) {
	const { rows } = await pool.query<{ id: string }>(
		"insert into run (kind, subject_id, lease_until) values ($1, $1, now() + interval '1 minute') returning id",
		[kind],
	);
	return () =>
		pool.query(
			"update run set status = 'done', finished_at = now() where id = $1",
			[rows[0]?.id],
		);
}

/** 直接写一条任务记录和它的运行，不经任务本身。 */
async function recorded(
	kind: string,
	state: "done" | "lost",
	lines: string[] = [],
) {
	const { rows } = await pool.query<{ id: number }>(
		`with x as (
			insert into run (kind, subject_id, status, lease_until, finished_at)
			values ($1, $1, $2, now() - interval '1 minute', $3) returning id
		), logged as (
			insert into run_event (run_id, seq, type, payload)
			select x.id, line.at, 'log', to_jsonb(line.text)
			from x, unnest($4::text[]) with ordinality as line(text, at)
		)
		insert into task_run (kind, run_id, source) select $1, id, 'test' from x returning id`,
		[
			kind,
			state === "done" ? "done" : "running",
			state === "done" ? new Date() : null,
			lines,
		],
	);
	const id = rows[0]?.id;
	assert.ok(id);
	return id;
}
const { auditEvent } = await import("#/platform/db/schema");
const { sql } = await import("drizzle-orm");

// 对齐测试直接从系统提示词提取首个序列，避免硬编码样例序列列表。
function answers() {
	return answerChat((system, _prompt) => {
		if (system === EXTRACT_SYSTEM)
			return {
				items: [
					{ text: "数据分析", depth: "做过" },
					{ text: "推荐系统", depth: "主导" },
				],
			};
		if (system.includes("属于哪个序列")) {
			return { seq: /^- (.+)$/m.exec(system)?.[1] ?? "" };
		}
		return { why: "合成", kind: "自成一项", target: "" };
	});
}

async function count(table: string, where = "true"): Promise<number> {
	const { rows } = await db.execute<{ n: number }>(
		sql`select count(*)::int as n from ${sql.identifier(table)} where ${sql.raw(where)}`,
	);
	return rows[0]?.n ?? 0;
}

function lane(state: Awaited<ReturnType<typeof tasksState>>, kind: string) {
	const found = state.lanes.find((one) => one.kind === kind);
	assert.ok(found);
	return found;
}

function latest(state: Awaited<ReturnType<typeof tasksState>>, kind: string) {
	return lane(state, kind).latest;
}

async function logText(runId: number | undefined): Promise<string> {
	return runId === undefined
		? ""
		: ((await taskLog(runId))?.log.join("\n") ?? "");
}

describe("同步与解析", () => {
	let restore = () => {};
	before(() => {
		restore = answers();
	});
	after(() => restore());

	test("同一类任务正在跑：不等的触发当场放弃，等的排到它结束再跑；别的类不受影响", async () => {
		const leave = await occupyLane("derive");
		assert.equal(await runTask("derive", { trigger: "cli" }), null);
		const other = await occupyLane("review");
		await other();
		let finished = false;
		const queued = runTask("derive", { trigger: "cli", wait: true }).then(
			(run) => {
				finished = true;
				return run;
			},
		);
		await sleep(100);
		assert.equal(finished, false);
		await leave();
		assert.equal((await queued)?.failure, null);
	});

	test("同步完就能按登记的文字搜到，只差解析才有的技能", async () => {
		const run = await runTask("sync", { trigger: "cli" });
		assert.ok(run);
		assert.equal(run.failure, null);

		assert.equal(await count("person"), 29);
		assert.equal(await count("record_stream"), 2);
		assert.equal(await count("employee_record"), 47);
		assert.ok((await count("experience")) > 20);
		assert.equal(
			await count(
				"experience",
				"not unemployed and not exists (select from experience_phrase ep where ep.experience_id = experience.id)",
			),
			0,
		);
		assert.equal(await count("experience_phrase", "route = 'skill'"), 0);
		assert.equal(await underived(), await count("experience"));

		const state = await tasksState();
		const sync = latest(state, "sync");
		assert.equal(sync?.outcome, "done");
		assert.equal(sync?.source, "csv-dir");
		assert.equal(sync?.trigger, "cli");
		assert.match(await logText(sync?.id), /人群 29 人/);
		const derive = state.lanes.find((lane) => lane.kind === "derive");
		assert.equal(derive?.derivation?.progress.done, 0);
	});

	test("自动解析遵从部署默认值和管理员设置，关闭期间仍可手动运行", async () => {
		const previous = process.env.DERIVE_SCHEDULE_ENABLED;
		const enabled = async () =>
			lane(await tasksState(), "derive").derivation?.automatic;
		try {
			delete process.env.DERIVE_SCHEDULE_ENABLED;
			assert.equal(await enabled(), true);
			process.env.DERIVE_SCHEDULE_ENABLED = "false";
			assert.equal(await enabled(), false);
			const runs = await count("task_run");
			await setAutomaticDerive(OWNER, false);
			delete process.env.DERIVE_SCHEDULE_ENABLED;
			assert.ok((await underived()) > 0);
			for (const trigger of ["schedule", "import"] as const)
				assert.equal(await runTask("derive", { trigger }), null);
			assert.equal(await count("task_run"), runs);
			// 外部交回结果后的那一轮不归这个开关管，否则交回的结果永远落不了库。
			const expected = await underived();
			const delivered = await runTask("derive", { trigger: "result" });
			assert.ok(delivered);
			assert.equal(delivered.failure, null);
			assert.equal((await taskLog(delivered.runId))?.processed, expected);
			await db.execute(
				sql`update experience set extract_applied=null where id=(select min(id) from experience)`,
			);
			const [request] = await db
				.insert(auditEvent)
				.values({ userId: OWNER, action: "request-derive", channel: "ui" })
				.returning({ id: auditEvent.id });
			assert.ok(request);
			const manual = await runTask("derive", {
				requestEventId: request.id,
				trigger: "admin",
			});
			assert.ok(manual);
			assert.equal(manual.failure, null);
			assert.equal((await taskLog(manual.runId))?.processed, 1);
			assert.equal(await enabled(), false);
			await setAutomaticDerive(OWNER, true);
			process.env.DERIVE_SCHEDULE_ENABLED = "false";
			assert.equal(await enabled(), true);
			await db.execute(
				sql`update experience set extract_applied=null where id=(select min(id) from experience)`,
			);
			assert.equal(
				(await runTask("derive", { trigger: "schedule" }))?.failure,
				null,
			);
			assert.equal(await underived(), 0);
			assert.equal(await runTask("derive", { trigger: "schedule" }), null);
		} finally {
			if (previous === undefined) delete process.env.DERIVE_SCHEDULE_ENABLED;
			else process.env.DERIVE_SCHEDULE_ENABLED = previous;
		}
	});

	test("解析给每一段算说法、连边、对齐序列，做完一段不剩", async () => {
		const run = await runTask("derive", { trigger: "cli" });
		assert.ok(run);
		assert.equal(run.failure, null);

		assert.ok((await count("phrase")) > 0);
		assert.ok((await count("experience_phrase")) > 0);
		assert.ok((await count("experience_phrase", "route = 'skill'")) > 0);
		assert.ok(
			(await count(
				"experience",
				"kind = 'external' and seq_inferred_l1 <> '' and seq_l1 = ''",
			)) > 0,
		);
		assert.equal(await underived(), 0);
		assert.equal(latest(await tasksState(), "derive")?.outcome, "done");
	});

	test("开放段再次同步会刷新时长并保留身份、说法边与解析版本", async () => {
		const before = await db.execute<{
			id: number;
			content_key: string;
			months: number;
			version: string;
			edges: number;
		}>(sql`
			select id, content_key, months, extract_applied as version,
			(select count(*)::int from experience_phrase ep where ep.experience_id = e.id) as edges
			from experience e where end_date is null and months > 12 order by id limit 1`);
		const original = before.rows[0];
		assert.ok(original);
		await assert.rejects(
			db.execute(sql`insert into profile_source(source_kind,person_id,visibility,org_path,active,captured_day,name)
			select 'hris',person_id,'org','',true,current_date,'' from experience where id=${original.id}`),
			(e: Error) =>
				(e.cause as { code?: string; constraint?: string })?.code === "23505" &&
				(e.cause as { constraint?: string }).constraint ===
					"hris_profile_per_person",
		);
		await db.execute(
			sql`update experience set months = 1 where id = ${original.id}`,
		);
		const run = await runTask("sync", { trigger: "cli" });
		assert.equal(run?.failure, null);
		const after = await db.execute<{
			id: number;
			content_key: string;
			months: number;
			version: string;
			edges: number;
		}>(sql`
			select id, content_key, months, extract_applied as version,
			(select count(*)::int from experience_phrase ep where ep.experience_id = e.id) as edges
			from experience e where id = ${original.id}`);
		assert.deepEqual(after.rows[0], original);
	});

	test("数据目录给出每条记录流的覆盖和取值", async () => {
		const { streamFacts } = await import("#/capabilities/search/discover");
		assert.deepEqual(await streamFacts("all"), [
			{
				first: "2023-01-01",
				kind: "status",
				label: "高潜人才池",
				latest: { end: null, start: "2024-01-01" },
				people: 2,
				period: "",
				periods: 2,
				stream: "hipo",
				values: ["入池"],
				suppressed: 0,
			},
			{
				first: "2023-01-01",
				kind: "rating",
				label: "绩效",
				latest: { end: "2026-06-30", start: "2026-01-01" },
				people: 8,
				period: "半年",
				periods: 7,
				stream: "perf",
				values: ["C", "B", "B+", "A", "A+"],
				suppressed: 0,
			},
		]);
	});

	test("数据页看得到每一段的解析结果", async () => {
		const { peoplePage, personDetail } = await import(
			"#/capabilities/people/data"
		);
		const list = await peoplePage("all", "", 1);
		assert.equal(list.total, 29);
		assert.equal(list.rows.length, 29);
		assert.equal(list.pages, 1);
		assert.equal(list.from, 1);
		assert.equal(await underived(), 0);
		const one = list.rows[0];
		assert.ok(one);
		assert.deepEqual(
			(await peoplePage("all", one.name, 1)).rows.map((row) => row.personId),
			[one.personId],
		);
		await db.execute(
			sql`update profile_source set name = ${`含%号`} where person_id = ${one.personId}`,
		);
		assert.deepEqual(
			(await peoplePage("all", "%", 1)).rows.map((row) => row.personId),
			[one.personId],
		);

		const person = await personDetail("all", one.personId);
		assert.ok(person);
		assert.ok(person.timeline.length > 0);
		const described = person.timeline.find(
			(segment) => segment.kind === "external" && segment.description,
		);
		if (described) {
			assert.deepEqual(described.skills, [
				{ text: "推荐系统", engagement: "主导" },
				{ text: "数据分析", engagement: "做过" },
			]);
		}
		assert.equal(await personDetail("all", "没有这个人"), null);
	});

	test("再同步一次是幂等的：段按内容认，解析结果原样留下", async () => {
		const edges = await count("experience_phrase");
		const run = await runTask("sync", { trigger: "cli" });
		assert.ok(run);
		assert.equal(run.failure, null);
		assert.equal(await count("person"), 29);
		assert.equal(await count("experience_phrase"), edges);
		assert.equal(await underived(), 0);
	});

	test("没有边指向的说法不留在表里", async () => {
		const orphans = async () =>
			count(
				"phrase",
				"not exists (select 1 from experience_phrase ep where ep.phrase_id = phrase.id)",
			);
		assert.equal(await orphans(), 0);

		await db.execute(sql`insert into phrase (text) values ('没人会指的说法')`);
		assert.equal(await orphans(), 1);

		const run = await runTask("sync", { trigger: "cli" });
		assert.ok(run);
		assert.equal(run.failure, null);
		assert.equal(await orphans(), 0);
	});

	test("一段的内容变了就是新段：旧段连边一起走，新段待解析", async () => {
		const { rows } = await db.execute<{ id: number }>(sql`
			update experience set description = description || '（改过）'
			where id = (select min(id) from experience where kind = 'external')
			returning id`);
		const changed = rows[0]?.id;
		assert.ok(changed);

		const run = await runTask("sync", { trigger: "cli" });
		assert.ok(run);
		assert.equal(run.failure, null);
		assert.equal(await count("experience", `id = ${changed}`), 0);
		assert.equal(await underived(), 1);
		assert.match(
			await logText(latest(await tasksState(), "sync")?.id),
			/新增 1 段、离开 1 段/,
		);
	});

	test("抽取答不出的长描述留在经历里就地匹配，不写进说法表", async () => {
		const long = Array.from({ length: 160 }, (_, i) =>
			createHash("sha256").update(String(i)).digest("hex"),
		).join("");
		await db.execute(sql`
			update experience set description = ${long}, extract_applied = null, align_applied = null
			where id = (select min(id) from experience where kind = 'external' and not unemployed)`);

		const restoreLong = answerChat((system, prompt) =>
			system === EXTRACT_SYSTEM && prompt.includes(long)
				? {}
				: system.includes("属于哪个序列")
					? { seq: "" }
					: { items: [] },
		);
		try {
			const run = await runTask("derive", { trigger: "cli" });
			assert.ok(run);
			assert.equal(run.failure, null);
		} finally {
			restoreLong();
			restore = answers();
		}
		assert.equal(await underived(), 0);
		const { rows } = await db.execute(
			sql`select from phrase where length(text) > 1000`,
		);
		assert.deepEqual(rows, []);
		const { findPhrases } = await import("#/capabilities/search/search");
		const [finding] = await findPhrases("all", [long.slice(-64)]);
		assert.ok(finding && "people" in finding);
		assert.equal(finding.descriptionPeople, 1);
	});

	test("后台跑的那一轮：一路轮询到成功，中间没有一刻像中断", async () => {
		const running = runTask("derive", { trigger: "cli" });
		const seen = new Set<TaskOutcome>();
		let state = await tasksState();
		while (latest(state, "derive")?.outcome === "running") {
			seen.add("running");
			await new Promise((resolve) => setTimeout(resolve, 20));
			state = await tasksState();
		}
		const run = await running;
		assert.ok(run);
		const final = latest(await tasksState(), "derive");
		assert.equal(final?.id, run.runId);
		seen.add(final?.outcome ?? "interrupted");

		assert.ok(!seen.has("interrupted"), "没有一刻读作中断");
		assert.equal(final?.outcome, "done");
		assert.equal(await underived(), 0);
	});

	test("中断的记录标记为中断，不影响下一次触发", async () => {
		const stale = {
			id: await recorded("review", "lost", ["跑到一半进程没了"]),
		};

		const stopped = latest(await tasksState(), "review");
		assert.equal(stopped?.id, stale.id);
		assert.equal(stopped?.outcome, "interrupted");
		assert.equal(stopped?.seconds, null);

		assert.equal((await tasksState()).running, false);

		const run = await runTask("review", { trigger: "cli" });
		assert.ok(run);
		assert.equal(run.failure, null);
		// 读的时候不改库；新一轮开始时才把租约过期的那一次改记成已中断，日志还在。
		assert.equal(
			await count(
				"run",
				`id = (select run_id from task_run where id = ${stale.id}) and status = 'failed' and error = 'interrupted'`,
			),
			1,
		);
		assert.deepEqual((await taskLog(stale.id))?.log, ["跑到一半进程没了"]);

		const runs = lane(await tasksState(), "review").runs.rows;
		assert.equal(runs[0]?.outcome, "done");
		assert.equal(
			runs.find((one) => one.id === stale.id)?.outcome,
			"interrupted",
		);
	});

	test("运行被停下：在途的模型调用当场取消，同步没开始写就不写，都记成已停止，下一次照常跑完", async () => {
		await pool.query("delete from conclusion where kind = 'extract'");
		await pool.query("update experience set extract_applied = null");
		const asked = Promise.withResolvers<void>();
		answerChat(() => {
			asked.resolve();
			return new Promise(() => {});
		});
		const deriving = runTask("derive", { trigger: "cli" });
		await asked.promise;
		assert.ok(await requestCancelRun({ kind: "derive", subjectId: "derive" }));
		assert.match((await deriving)?.failure ?? "", /中止/);
		const stopped = latest(await tasksState(), "derive");
		assert.equal(stopped?.outcome, "stopped");
		assert.equal(stopped?.error, null);
		assert.ok(await underived());

		await pool.query(
			"insert into sequence_catalog (seq_l1, seq_l2) values ('合成', '同步会清掉它')",
		);
		const kept = () => count("sequence_catalog", "seq_l1 = '合成'");
		const syncing = await runTask("sync", {
			trigger: "cli",
			echo: (line) => {
				if (line.startsWith("切段与校验")) void abortHeldRuns();
			},
		});
		assert.ok(syncing?.failure);
		assert.equal(latest(await tasksState(), "sync")?.outcome, "stopped");
		assert.equal(await kept(), 1);

		restore = answers();
		for (const kind of ["sync", "derive"] as const)
			assert.equal((await runTask(kind, { trigger: "cli" }))?.failure, null);
		assert.equal(await kept(), 0);
		assert.equal(await underived(), 0);
	});

	test("跑失败时，那一行说得出为什么，连它的来由", async () => {
		const configured = process.env.TALENT_SOURCE;
		process.env.TALENT_SOURCE = "/__talent_search_missing__/没有这个适配器.ts";
		let failure: string | null = null;
		try {
			const run = await runTask("sync", { trigger: "cli" });
			assert.ok(run);
			failure = run.failure;
		} finally {
			if (configured === undefined) delete process.env.TALENT_SOURCE;
			else process.env.TALENT_SOURCE = configured;
		}
		assert.match(failure ?? "", /读取数据源 没有这个适配器 失败/);

		const broken = latest(await tasksState(), "sync");
		assert.equal(broken?.outcome, "failed");
		assert.equal(broken?.error, failure);
		const log = await logText(broken?.id);
		assert.match(log, /✖ 读取数据源/);
		assert.match(log, /↳/);
		assert.equal(await count("person"), 29);
	});
});

test("词表的判定生效，一条技能边都不动", async () => {
	const previous = process.env.REVIEW_JUDGE;
	process.env.REVIEW_JUDGE = "external";
	const restore = answers();
	const judgedAs = async (
		near: { word: string; people: number }[],
		judgment: unknown,
	) => {
		await db.execute(sql`delete from review_word`);
		await collect(pool, reviewVersion(), [
			{ word: "数据分析", people: 3, writers: 3, near },
		]);
		const { words, guide } = await claimReviewBatch();
		assert.deepEqual(
			await submitReviewItem({
				id: words[0]?.id,
				guideIdentity: guide.identity,
				judge: "test",
				judgment,
			}),
			{ ok: true, submission: "accepted" },
		);
	};
	try {
		await judgedAs([], {
			why: "属于业务分析",
			kind: "属于",
			target: "业务分析",
		});
		assert.equal((await runTask("review", { trigger: "cli" }))?.failure, null);
		assert.equal(await count("term", "word = '业务分析'"), 1);
		const edges = sql`select array_agg(ep.experience_id || ':' || p.text order by ep.experience_id, p.text)::text as all
			from experience_phrase ep join phrase p on p.id = ep.phrase_id where ep.route = 'skill'`;
		const before = (await db.execute<{ all: string }>(edges)).rows[0]?.all;
		assert.ok(before);
		await judgedAs([{ word: "业务分析", people: 100 }], {
			why: "同一能力的写法",
			kind: "同一件事",
			target: "业务分析",
		});
		assert.equal((await runTask("review", { trigger: "cli" }))?.failure, null);
		assert.equal(
			await count("term", "word = '业务分析' and canonical = '数据分析'"),
			1,
		);
		assert.equal(
			(await db.execute<{ all: string }>(edges)).rows[0]?.all,
			before,
		);
	} finally {
		restore();
		if (previous === undefined) delete process.env.REVIEW_JUDGE;
		else process.env.REVIEW_JUDGE = previous;
	}
});

test("失败批次回滚，重试只计算剩余的段", async () => {
	const n = 201;
	await seed(
		Array.from({ length: n }, (_, index) => ({
			personId: `synthetic-batch-${index}`,
			name: `合成批次${index}`,
			segments: [{ title: "合成岗位", months: 12 }],
		})),
	);
	const pending = await underived();
	assert.ok(pending >= n);
	const restore = answers();
	try {
		// 用临时 CHECK 约束拦截第二批累计提交，模拟首批 200 段成功后的中途失败。
		await pool.query(
			"alter table task_run add constraint synthetic_batch_limit check (processed <= 200) not valid",
		);
		try {
			const run = await runTask("derive", { trigger: "cli" });
			assert.ok(run);
			assert.match(run.failure ?? "", /synthetic_batch_limit/);
			assert.equal((await taskLog(run.runId))?.processed, 200);
		} finally {
			await pool.query(
				"alter table task_run drop constraint synthetic_batch_limit",
			);
		}
		const left = await underived();
		assert.equal(left, pending - 200);
		const retried = await runTask("derive", { trigger: "cli" });
		assert.ok(retried);
		assert.equal(retried.failure, null);
		assert.equal((await taskLog(retried.runId))?.processed, left);
		assert.equal(await underived(), 0);
	} finally {
		restore();
	}
});

test("运行记录一页一页地给，最近那一次不随翻页走", async () => {
	const kind = "sync" as const;
	await db.execute(sql`delete from task_run where kind = 'sync'`);
	for (let i = 0; i < 8; i++) await recorded(kind, "done", [`第 ${i + 1} 次`]);

	const first = lane(await tasksState(), kind);
	assert.equal(first.runs.total, 8);
	assert.equal(first.runs.pages, 2);
	assert.equal(first.runs.page, 1);
	assert.equal(first.runs.rows.length, 6);
	assert.equal(first.latest?.id, first.runs.rows[0]?.id);

	const second = lane(await tasksState({ sync: 2 }), kind);
	assert.equal(second.runs.page, 2);
	assert.equal(second.runs.from, 7);
	assert.equal(second.runs.rows.length, 2);
	const both = [...first.runs.rows, ...second.runs.rows].map((one) => one.id);
	assert.deepEqual(
		both,
		[...both].sort((a, b) => b - a),
	);
	assert.equal(new Set(both).size, 8);
	assert.equal(second.latest?.id, first.latest?.id);

	const beyond = lane(await tasksState({ sync: 999 }), kind);
	assert.equal(beyond.runs.page, 2);
	assert.equal(beyond.runs.rows.length, 2);
	assert.equal(lane(await tasksState({ sync: 2 }), "review").runs.page, 1);
});

describe("说法规划", () => {
	const segment = (row: Partial<ExperienceRow & { id: number }>) => ({
		id: 1,
		emp_id: "E1",
		kind: "internal" as const,
		unemployed: false,
		start_date: "2020-01-01",
		end_date: null,
		company: "",
		department: "平台技术部",
		department_path: "示例科技>技术中心>平台技术部",
		company_meta: null,
		title: "算法工程师",
		seq_l1: "技术",
		seq_l2: "算法",
		seq_l3: "",
		seq_inferred_l1: "",
		seq_inferred_l2: "",
		level: "",
		description: "",
		months: 12,
		...row,
	});
	const outside = segment({
		id: 7,
		kind: "external",
		unemployed: false,
		company: "云枢智能",
		department: "",
		department_path: "",
		seq_l1: "",
		seq_l2: "",
		description: "负责推荐系统召回",
	});

	test("公司内有任职记录与部门全路径，入职前有岗位与公司；简历原文不进词典", () => {
		const links = registeredLinks([segment({}), outside]);
		const role = "技术 · 算法｜算法工程师";
		assert.deepEqual(
			links.map((l) => [l.experienceId, l.route, l.text]),
			[
				[1, "role", role],
				[1, "department", "示例科技>技术中心>平台技术部"],
				[7, "title", "算法工程师"],
				[7, "company", "云枢智能"],
			],
		);
	});

	test("空语料不产出说法和边", () => {
		assert.deepEqual(registeredLinks([]), []);
		assert.deepEqual(skillLinks([]), []);
	});

	test("读过的段加上抽出来的能力，没读过的没有", () => {
		const links = skillLinks([
			{ row: segment({}), extraction: { status: "skipped" } },
			{
				row: outside,
				extraction: {
					status: "done",
					value: {
						items: [
							{ text: "算法工程师", engagement: "做过" },
							{ text: "召回", engagement: null },
							{ text: "推荐系统", engagement: "主导" },
						],
					},
				},
			},
		]);
		assert.deepEqual(links, [
			{
				experienceId: 7,
				route: "skill",
				text: "算法工程师",
				engagement: "做过",
			},
			{ experienceId: 7, route: "skill", text: "召回", engagement: null },
			{
				experienceId: 7,
				route: "skill",
				text: "推荐系统",
				engagement: "主导",
			},
		]);
	});
});

test("进度日志暂时写入失败时，成功收尾仍保存完整日志", async () => {
	const query = pool.query.bind(pool);
	let failed = false;
	const broken = mock.method(
		pool,
		"query",
		(...args: Parameters<typeof pool.query>) => {
			const statement = args[0] as unknown;
			const text =
				typeof statement === "string"
					? statement
					: ((statement as { text?: string } | null)?.text ?? "");
			if (!failed && text.includes("insert into run_event")) {
				failed = true;
				return Promise.reject(new Error("合成日志写入失败"));
			}
			return query(...args);
		},
	);
	// 同步很快，等不到定时落库；在已经有日志之后把一次取连接拖过落库间隔，让中途那次写入真的发生。
	// pool.query 自己也经 connect 取连接（回调形式），只拖不带回调的那一种。
	const connect = pool.connect.bind(pool) as (
		...args: unknown[]
	) => Promise<unknown>;
	const output: string[] = [];
	let stalled = false;
	const slow = mock.method(pool, "connect", (...args: unknown[]) => {
		if (args.length > 0 || stalled || output.length === 0)
			return connect(...args);
		stalled = true;
		return sleep(600).then(() => connect());
	});
	const logged = mock.method(console, "error", () => {});
	let run: Awaited<ReturnType<typeof runTask>>;
	try {
		run = await runTask("sync", {
			trigger: "cli",
			echo: (line) => {
				output.push(line);
			},
		});
	} finally {
		slow.mock.restore();
		broken.mock.restore();
		logged.mock.restore();
	}
	assert.ok(failed, "已触发一次日志写入故障");
	assert.ok(run);
	assert.equal(run.failure, null);
	assert.ok(output.length > 0);
	assert.deepEqual((await taskLog(run.runId))?.log, output);
});

test("事务没能回滚干净的连接不还回池里", async () => {
	const client = await pool.connect();
	const query = client.query.bind(client);
	const release = mock.method(client, "release");
	const broken = mock.method(client, "query", (text: string) =>
		text === "rollback"
			? Promise.reject(new Error("合成回滚失败"))
			: query(text),
	);
	const connect = mock.method(pool, "connect", async () => client);
	try {
		await assert.rejects(
			withTransaction(async () => {
				throw new Error("合成业务失败");
			}),
			/合成业务失败/,
		);
	} finally {
		connect.mock.restore();
		broken.mock.restore();
		release.mock.restore();
	}
	assert.equal(release.mock.calls[0]?.arguments[0], true);
});

test("传入 refresh 时即使自动解析关闭且全部已解析也不被短路", async () => {
	const runs = await count("task_run", "kind = 'derive'");
	await setAutomaticDerive(OWNER, false);
	try {
		assert.equal(await underived(), 0);
		assert.equal(await runTask("derive", { trigger: "schedule" }), null);
		const refreshed = await runTask("derive", {
			trigger: "schedule",
			refresh: { retryFailed: true },
		});
		assert.ok(refreshed);
		assert.equal(refreshed.failure, null);
		assert.equal(await count("task_run", "kind = 'derive'"), runs + 1);
	} finally {
		await setAutomaticDerive(OWNER, true);
	}
});

test("tasksState 与 taskLog 在 talent_reader RLS 下仅管理员可见系统任务", async () => {
	const adminId = await account("tasks-rls-admin", [ORG]);
	const userId = await account("tasks-rls-user", [ORG]);
	await db.execute(
		sql`update auth_user set role = 'admin' where id = ${adminId}`,
	);
	const runId = await recorded("sync", "done", ["仅管理员可见日志"]);

	const adminState = await tasksState({}, { account: adminId });
	assert.equal(latest(adminState, "sync")?.id, runId);
	assert.deepEqual((await taskLog(runId, { account: adminId }))?.log, [
		"仅管理员可见日志",
	]);

	const userState = await tasksState({}, { account: userId });
	assert.equal(latest(userState, "sync"), null);
	assert.equal(userState.running, false);
	assert.equal(await taskLog(runId, { account: userId }), null);
});

test("wait 排队等待可被 signal 立即唤醒退出", async () => {
	const leave = await occupyLane("derive");
	const controller = new AbortController();
	const startedAt = performance.now();
	try {
		const timer = setTimeout(() => controller.abort(), 50);
		try {
			const result = await runTask("derive", {
				trigger: "cli",
				wait: true,
				signal: controller.signal,
			});
			assert.equal(result, null);
			assert.ok(performance.now() - startedAt < 500);
		} finally {
			clearTimeout(timer);
		}
	} finally {
		await leave();
	}
});

test("数据源含重复经历行时同步去重入库不触发唯一约束错误", async () => {
	const { mkdtemp, rm, writeFile } = await import("node:fs/promises");
	const { tmpdir } = await import("node:os");
	const { join } = await import("node:path");
	const dir = await mkdtemp(join(tmpdir(), "talent-dup-exp-"));
	const previous = process.env.TALENT_CSV_DIR;
	process.env.TALENT_CSV_DIR = dir;
	try {
		await writeFile(
			join(dir, "employees.csv"),
			"emp_id,name,hire_date,education_level,school,school_tier,overseas_educated,recruitment\nE1,合成甲,2022-01-01,本科,合成大学,,false,社招\n",
		);
		await writeFile(
			join(dir, "assignments.csv"),
			"emp_id,start_date,end_date,department,department_path,title,level,seq_l1,seq_l2,seq_l3,segment_key\nE1,2022-01-01,,研发部,示例科技>研发部,工程师,P6,技术,后端,,\nE1,2022-01-01,,研发部,示例科技>研发部,工程师,P6,技术,后端,,\n",
		);
		await writeFile(
			join(dir, "external.csv"),
			"emp_id,start_date,end_date,company,title,description,company_tag,nature,unemployed\nE1,2020-01-01,2021-12-31,合成公司,开发,负责服务端,,,false\nE1,2020-01-01,2021-12-31,合成公司,开发,负责服务端,,,false\n",
		);
		await writeFile(join(dir, "levels.csv"), "level,band,rank\nP6,中级,6\n");
		await writeFile(join(dir, "sequences.csv"), "seq_l1,seq_l2\n技术,后端\n");
		const run = await runTask("sync", { trigger: "cli" });
		assert.ok(run);
		assert.equal(run.failure, null);
		assert.equal(await count("experience"), 2);
		assert.match(await logText(run.runId), /经历整行重复 2 段，已去重/);
	} finally {
		if (previous === undefined) delete process.env.TALENT_CSV_DIR;
		else process.env.TALENT_CSV_DIR = previous;
		await rm(dir, { recursive: true, force: true });
	}
});
