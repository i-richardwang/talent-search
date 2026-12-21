import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { after, before, describe, mock, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import type { ExperienceRow } from "#/capabilities/corpus/pipeline";
import type { TaskOutcome } from "#/kernel/task";
import { answerChat, OWNER, seed, setup } from "./fixture";

const teardown = await setup();
after(teardown);

const { runTask } = await import("#/agents/corpus/tasks");
const { tasksState, taskLog, deriveProgress, setAutomaticDerive } =
	await import("#/capabilities/corpus/tasks");
const { phrasePlan } = await import("#/capabilities/corpus/derive");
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
const { withTransaction } = await import("#/platform/db/transaction");

const LANE =
	"hashtextextended('talent_task:' || current_schema() || ':' || $1, 0)";

/** 另起一条连接占住某一类任务的锁，模拟这一类任务正在别处运行。 */
async function occupyLane(kind: string) {
	const client = await pool.connect();
	await client.query(`select pg_advisory_lock(${LANE})`, [kind]);
	return async () => {
		await client.query(`select pg_advisory_unlock(${LANE})`, [kind]);
		client.release();
	};
}

// 销毁连接后服务端异步释放会话级锁，轮询等它放掉。
async function laneFree(kind: string) {
	for (const started = Date.now(); Date.now() - started < 2_000; ) {
		const leave = await occupyLaneIfFree(kind);
		if (leave) {
			await leave();
			return true;
		}
		await sleep(20);
	}
	return false;
}

async function occupyLaneIfFree(kind: string) {
	const client = await pool.connect();
	const { rows } = await client.query<{ free: boolean }>(
		`select pg_try_advisory_lock(${LANE}) as free`,
		[kind],
	);
	if (!rows[0]?.free) {
		client.release();
		return null;
	}
	return async () => {
		await client.query(`select pg_advisory_unlock(${LANE})`, [kind]);
		client.release();
	};
}
const { auditEvent, taskRun } = await import("#/platform/db/schema");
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
		const other = await occupyLaneIfFree("review");
		assert.ok(other, "解析在跑时词表整理的锁是空的");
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

	test("同步只搬原始的一半：人和段进来了，说法一条都没有", async () => {
		const run = await runTask("sync", { trigger: "cli" });
		assert.ok(run);
		assert.equal(run.failure, null);

		assert.equal(await count("person"), 29);
		assert.equal(await count("record_stream"), 2);
		assert.equal(await count("employee_record"), 47);
		assert.ok((await count("experience")) > 20);
		assert.equal(await count("phrase"), 0);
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
				.values({ userId: OWNER, action: "request-derive" })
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

	test("抽取答不出的长描述整段当说法，长过 btree 一行也照样写进去", async () => {
		// 使用不可压缩的哈希拼接串绕过 TOAST 压缩，确保超过 btree 2704 字节单行上限。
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
		const { rows } = await db.execute<{ n: number }>(sql`
			select count(*)::int as n from experience_phrase ep
			join phrase p on p.id = ep.phrase_id
			where ep.route = 'description' and p.text = ${long}`);
		assert.equal(rows[0]?.n, 1);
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
		const [stale] = await db
			.insert(taskRun)
			.values({ kind: "review", log: ["跑到一半进程没了"] })
			.returning({ id: taskRun.id });
		assert.ok(stale);

		const stopped = latest(await tasksState(), "review");
		assert.equal(stopped?.id, stale.id);
		assert.equal(stopped?.outcome, "interrupted");
		assert.equal(stopped?.seconds, null);

		assert.equal((await tasksState()).running, false);

		const run = await runTask("review", { trigger: "cli" });
		assert.ok(run);
		assert.equal(run.failure, null);
		// 新一轮拿到这一类的锁，说明旧的那轮确实不在了，库里也改记成已中断。
		assert.equal(
			await count("task_run", `id = ${stale.id} and status = 'interrupted'`),
			1,
		);

		const runs = lane(await tasksState(), "review").runs.rows;
		assert.equal(runs[0]?.outcome, "done");
		assert.equal(
			runs.find((one) => one.id === stale.id)?.outcome,
			"interrupted",
		);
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
	await db.insert(taskRun).values(
		Array.from({ length: 8 }, (_, i) => ({
			kind,
			source: "test",
			log: [`第 ${i + 1} 次`],
			finishedAt: new Date(),
			status: "done" as const,
		})),
	);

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
		department_path: "示例科技/技术中心/平台技术部",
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

	test("公司内一段序列和岗位一句，入职前岗位一条，部门名和公司名不进；没读过的段把整段原文当说法", () => {
		const { texts, links } = phrasePlan(
			[segment({}), outside].map((row) => ({
				row,
				extraction: { status: "skipped" },
			})),
		);
		const role = "技术 · 算法｜算法工程师";
		assert.deepEqual(texts, [role, "算法工程师", "负责推荐系统召回"]);
		assert.deepEqual(
			links.map((l) => [l.experienceId, l.route, l.text]),
			[
				[1, "role", role],
				[7, "title", "算法工程师"],
				[7, "description", "负责推荐系统召回"],
			],
		);
	});

	test("空语料不产出说法和边", () => {
		assert.deepEqual(phrasePlan([]), { texts: [], links: [] });
	});

	test("抽出来的能力和岗位共用同一张说法表；读过的段原文不再是说法", () => {
		const { texts, links } = phrasePlan([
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
		assert.equal(texts.filter((t) => t === "算法工程师").length, 1);
		assert.deepEqual(texts.slice(-2), ["召回", "推荐系统"]);
		assert.deepEqual(
			links.filter((l) => l.experienceId === 7 && l.route === "skill"),
			[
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
			],
		);
		assert.ok(!texts.includes("负责推荐系统召回"));
		assert.ok(!links.some((l) => l.route === "description"));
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
			if (
				!failed &&
				typeof statement === "string" &&
				statement.startsWith("update task_run set log")
			) {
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

for (const wait of [false, true]) {
	test(`取任务锁时结果未知，连接销毁而不回池（wait=${wait}）`, async () => {
		const client = await pool.connect();
		const query = client.query.bind(client);
		const failure = new Error("合成锁响应失败");
		const release = mock.method(client, "release");
		const connect = mock.method(pool, "connect", async () => client);
		const broken = mock.method(
			client,
			"query",
			async (text: string, values: unknown[]) => {
				await query(text, values);
				throw failure;
			},
		);
		try {
			await assert.rejects(
				runTask("review", { trigger: "cli", wait }),
				(error) => error === failure,
			);
		} finally {
			connect.mock.restore();
			broken.mock.restore();
			release.mock.restore();
		}
		assert.equal(release.mock.calls.length, 1);
		assert.equal(release.mock.calls[0]?.arguments[0], true);
		assert.ok(await laneFree("review"));
	});
}

test("收尾时解锁失败，持锁的连接销毁而不是带着锁回池", async () => {
	const client = await pool.connect();
	const query = client.query.bind(client);
	const release = mock.method(client, "release");
	const broken = mock.method(
		client,
		"query",
		(text: string, values?: unknown[]) =>
			text.includes("pg_advisory_unlock")
				? Promise.reject(new Error("合成收尾失败"))
				: query(text, values),
	);
	const connect = pool.connect.bind(pool) as (
		...args: unknown[]
	) => Promise<unknown>;
	let handed = false;
	const first = mock.method(pool, "connect", (...args: unknown[]) => {
		if (handed || args.length > 0) return connect(...args);
		handed = true;
		return Promise.resolve(client);
	});
	try {
		const run = await runTask("sync", { trigger: "cli" });
		assert.equal(run?.failure, null);
	} finally {
		first.mock.restore();
		broken.mock.restore();
		release.mock.restore();
	}
	assert.equal(release.mock.calls.at(-1)?.arguments[0], true);
	assert.ok(await laneFree("sync"));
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
