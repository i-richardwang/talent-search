import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { recruitingBatch } from "#/capabilities/ingestion/recruiting-contract";
import type { Resume } from "#/kernel/resume";
import { PUBLIC_RANGE } from "#/kernel/visibility";
import { addEmployee, OWNER, setup } from "./fixture";
import { pdf } from "./synthetic-pdf";

const teardown = await setup();
const filesDir = await mkdtemp(join(tmpdir(), "lock-order-files-"));
process.env.TALENT_FILES_DIR = filesDir;
after(async () => {
	await teardown();
	await rm(filesDir, { recursive: true, force: true });
});
// 不配解析模型：解析任务直接按原文连说法，这里只看它和别的写入怎么排队。
for (const key of Object.keys(process.env))
	if (/^(LLM|EXTRACT)_/.test(key)) delete process.env[key];

const { pool } = await import("#/platform/db");
const { phraseExclusiveLock } = await import("#/platform/db/locks");
const { withTransaction } = await import("#/platform/db/transaction");
const { derive } = await import("#/capabilities/corpus/derive");
const { pruneOrphanPhrases } = await import("#/capabilities/corpus/phrases");
const {
	applyJudgments,
	collectWords,
	read: readTermTable,
	renameItems,
	sendBack,
} = await import("#/capabilities/corpus/vocabulary");
const { validate: validateTerms } = await import(
	"#/capabilities/corpus/vocabulary-rules"
);
const { claimReviewBatch, submitReviewItem } = await import(
	"#/capabilities/corpus/work-queue"
);
const { importRecruitingBatch } = await import(
	"#/capabilities/ingestion/recruiting-import"
);
const { decideImport, uploadResume } = await import(
	"#/capabilities/pool/talent-import"
);
const { commitCommands, submitCommand } = await import(
	"#/capabilities/executor"
);
const { actorOf } = await import("#/platform/auth/access");
const { removeSource } = await import("./seed-helpers");
const { runTask } = await import("#/agents/corpus/tasks");

const ownerActor = actorOf(
	{
		id: OWNER,
		name: "合成账号",
		username: "synthetic.owner",
		role: "admin",
		poolAccess: "operate",
	},
	{ kind: "session" },
);

/** 每位候选人两段经历；整批的说法倒着写，和解析按编号取行的次序相反。 */
function batchOf(
	people: { id: string; phone?: string }[],
	titles: readonly string[],
) {
	return recruitingBatch(
		{
			source: "lock-order",
			candidates: people.map(({ id, phone = "" }) => ({
				candidate_id: id,
				visibility: "public",
				name: `合成${id}`,
				phone,
				...Object.fromEntries(
					[
						"recruitment",
						"education_level",
						"school",
						"major",
						"graduation_year",
						"school_tier",
						"overseas_educated",
						"email",
						"wechat",
					].map((column) => [column, ""]),
				),
			})),
			experiences: people.flatMap(({ id }) =>
				titles.map((title, i) => ({
					candidate_id: id,
					type: "work",
					company: "合成公司",
					title,
					start_date: `201${i}-01`,
					end_date: `201${i}-12`,
					description: `${title}的工作`,
				})),
			),
		},
		"2026-01-15",
	);
}

const importing = (batch: ReturnType<typeof batchOf>) =>
	importRecruitingBatch(batch, { actorId: OWNER });
const idle = async () => ({ answered: 0, last: null });
const deriving = () =>
	derive(() => {}, {
		signal: new AbortController().signal,
		budgetMs: 10_000,
		solve: { derive: async () => {}, review: idle },
	});
const stale = () =>
	pool.query("update experience set extract_applied=null, align_applied=null");

/** 占住说法的排他锁，等 waiting 里的写入逐个排上队，再放开看它们能不能都做完。 */
async function releasedTogether<T>(waiting: (() => Promise<T>)[]) {
	const held = Promise.withResolvers<number>();
	const release = Promise.withResolvers<void>();
	const gate = withTransaction(async (c) => {
		await phraseExclusiveLock(c);
		const { rows } = await c.query<{ pid: number }>(
			"select pg_backend_pid() as pid",
		);
		held.resolve(rows[0]?.pid ?? 0);
		await release.promise;
	});
	const pid = await held.promise;
	const started: Promise<T>[] = [];
	try {
		for (const start of waiting) {
			started.push(start());
			const deadline = Date.now() + 4000;
			for (;;) {
				const { rows } = await pool.query<{ n: number }>(
					`with recursive queue(pid) as (
						select $1::int
						union
						select a.pid from pg_stat_activity a join queue q on q.pid=any(pg_blocking_pids(a.pid))
					) select count(*)::int - 1 as n from queue`,
					[pid],
				);
				if ((rows[0]?.n ?? 0) >= started.length) break;
				assert.ok(Date.now() < deadline, "写入没有排上队");
				await sleep(5);
			}
		}
	} finally {
		release.resolve();
		await gate;
	}
	return Promise.all(started);
}

test("招聘批次重导与解析同时改同一批经历：两边都做完，不互等", async () => {
	const batch = batchOf([{ id: "A" }, { id: "B" }], ["后端工程师", "架构师"]);
	await importing(batch);
	await stale();
	await releasedTogether<unknown>([() => importing(batch), deriving]);
	const {
		rows: [left],
	} = await pool.query(
		`select count(*)::int as n from experience e where not exists(
			select from experience_phrase ep where ep.experience_id=e.id and ep.route='title')`,
	);
	assert.deepEqual(left, { n: 0 }, "每段经历都连着说法");
});

test("解析、招聘批次、删资料与清理一起跑，新说法的插入次序互相交错也没有一个死锁", async () => {
	const titles = ["丙岗", "乙岗", "甲岗"];
	for (let round = 0; round < 8; round++) {
		const fresh = titles.map((title) => `${title}${round}`);
		await importing(batchOf([{ id: "A" }, { id: "B" }], fresh));
		await stale();
		const {
			rows: [source],
		} = await pool.query<{ id: string }>(
			"select s.id from profile_source s where s.name='合成B'",
		);
		await Promise.all([
			deriving(),
			importing(
				batchOf(
					[{ id: "A" }, { id: `C${round}` }],
					fresh.toReversed().map((title) => `${title}新`),
				),
			),
			removeSource(OWNER, source?.id ?? ""),
			pruneOrphanPhrases(),
		]);
	}
	await pruneOrphanPhrases();
	const { rows } = await pool.query(
		`select (select count(*)::int from phrase p where not exists(
				select from experience_phrase ep where ep.phrase_id=p.id)) as orphans,
			(select count(*)::int from person where person_id not in (select person_id from profile_source)) as empty`,
	);
	assert.deepEqual(rows, [{ orphans: 0, empty: 0 }]);
});

test("同步移走离职员工时，正在给这个人发布的外部资料不会连人一起被删", async () => {
	const phone = "13900001234";
	const source = await addEmployee({ personId: "GONE", name: "合成离职" });
	const { contactKeys } = await import("#/platform/db/identity-keys");
	for (const { kind, value } of contactKeys({ phone, email: "" }))
		await pool.query(
			"insert into person_identity(source_id,person_id,kind,value) values($1,'GONE',$2,$3)",
			[source, kind, value],
		);
	const { person } = await releasedTogether<unknown>([
		() => importing(batchOf([{ id: "GONE-EXT", phone }], ["算法工程师"])),
		() => runTask("sync", { trigger: "cli", wait: true }),
	]).then(([imported, synced]) => {
		assert.equal(
			(synced as Awaited<ReturnType<typeof runTask>>)?.failure,
			null,
		);
		return {
			person: (imported as Awaited<ReturnType<typeof importing>>).people.get(
				"GONE-EXT",
			),
		};
	});
	assert.equal(person, "GONE", "按电话认出是同一个人");
	const { rows } = await pool.query(
		`select p.is_employee, array(select source_kind from profile_source s where s.person_id=p.person_id) as sources,
			(select count(*)::int from experience e where e.person_id=p.person_id) as experiences
		 from person p where p.person_id='GONE'`,
	);
	assert.deepEqual(rows, [
		{ is_employee: false, sources: ["recruiting_batch"], experiences: 1 },
	]);
});

test("③ 级 termLock（词表整理写入）与 sync / derive / pruneOrphanPhrases 并发无死锁且词表一致", async () => {
	// 至少 2 位不同人员写过同一岗位词，确保词进入 term_in_use 与 review_queue
	await importing(
		batchOf(
			[{ id: "TERM-A" }, { id: "TERM-B" }],
			["分布式存储工程师", "高并发架构师"],
		),
	);
	await collectWords(() => {});
	const batch = await claimReviewBatch(20);
	assert.ok(batch.words.length > 0, "应收集到待判定的词");
	for (const word of batch.words) {
		await submitReviewItem(
			{
				id: word.id,
				guideIdentity: batch.guide.identity,
				judge: "builtin",
				judgment: { kind: "alone", reason: "合成并发测试" },
			},
			{ model: "fake" },
		);
	}

	for (let round = 0; round < 3; round++) {
		await stale();
		const results = await Promise.all([
			applyJudgments(() => {}),
			renameItems(() => {}),
			sendBack(() => {}, { scope: "all" }),
			deriving(),
			runTask("sync", { trigger: "cli", wait: true }),
			pruneOrphanPhrases(),
		]);
		const synced = results[4];
		assert.equal(synced?.failure, null);
		// 下一轮重新入队并给判定，覆盖连续多轮交错
		await collectWords(() => {});
		const nextBatch = await claimReviewBatch(20);
		for (const word of nextBatch.words) {
			await submitReviewItem(
				{
					id: word.id,
					guideIdentity: nextBatch.guide.identity,
					judge: "builtin",
					judgment: { kind: "alone", reason: "合成并发测试" },
				},
				{ model: "fake" },
			);
		}
	}

	await applyJudgments(() => {});
	await pruneOrphanPhrases();
	const table = await readTermTable(pool);
	validateTerms(table);
	const {
		rows: [orphans],
	} = await pool.query<{ n: number }>(
		"select count(*)::int as n from phrase p where not exists (select from experience_phrase ep where ep.phrase_id=p.id)",
	);
	assert.equal(orphans?.n, 0);
});

test("PDF 简历人工裁决（decideImport）与 derive / sync / pruneOrphanPhrases 并发无死锁且资料一致", async () => {
	const resumeIds: string[] = [];
	for (let i = 0; i < 3; i++) {
		const bytes = pdf(`合成简历内容 ${i}`);
		const importId = await uploadResume(
			OWNER,
			PUBLIC_RANGE,
			`synthetic-lock-${i}.pdf`,
			bytes,
		);
		const draft: Resume = {
			name: `合成简历人${i}`,
			school: "合成大学",
			education: "本科",
			contacts: {
				email: `lock-resume-${i}@example.invalid`,
				phone: `1380000100${i}`,
				wechat: "",
			},
			experiences: [
				{
					company: "合成科技",
					title: `内核研发${i}`,
					start: "2022-01",
					end: "2024-12",
					description: `负责内核模块${i}研发`,
				},
			],
		};
		await pool.query(
			"update resume_import set status='review', draft=$2::jsonb where id=$1",
			[importId, JSON.stringify(draft)],
		);
		resumeIds.push(importId);
	}

	await stale();
	// 第一份借助排他锁同步点与 sync/derive 真正正面竞争
	const [firstImport, ...restImports] = resumeIds;
	assert.ok(firstImport);
	await releasedTogether<unknown>([
		() => decideImport(OWNER, firstImport, { action: "new" }),
		() => runTask("sync", { trigger: "cli", wait: true }),
		deriving,
	]).then(([, synced]) => {
		assert.equal(
			(synced as Awaited<ReturnType<typeof runTask>>)?.failure,
			null,
		);
	});

	// 其余裁决与 derive / sync / pruneOrphanPhrases 自由并发交错
	await Promise.all([
		...restImports.map((id) => decideImport(OWNER, id, { action: "new" })),
		deriving(),
		runTask("sync", { trigger: "cli", wait: true }).then((r) => {
			assert.equal(r?.failure, null);
		}),
		pruneOrphanPhrases(),
	]);

	await pruneOrphanPhrases();
	const { rows } = await pool.query<{
		id: string;
		status: string;
		person_id: string | null;
	}>(
		"select id, status, person_id from resume_import where id = any($1::text[]) order by id",
		[resumeIds],
	);
	assert.equal(rows.length, resumeIds.length);
	for (const row of rows) {
		assert.equal(row.status, "added");
		assert.ok(row.person_id);
	}
	const {
		rows: [orphans],
	} = await pool.query<{ n: number }>(
		"select count(*)::int as n from phrase p where not exists (select from experience_phrase ep where ep.phrase_id=p.id)",
	);
	assert.equal(orphans?.n, 0);
});

test("executor（commitCommands）与 sync / removeSource 并发无死锁且幂等/业务状态一致", async () => {
	// 准备两位外部候选人：一位保留（跟进+入清单），一位在并发中被 removeSource 删除
	const seeded = await importing(
		batchOf(
			[{ id: "EXEC-KEEP" }, { id: "EXEC-DROP" }],
			["推荐算法工程师", "搜索工程师"],
		),
	);
	const keepPerson = seeded.people.get("EXEC-KEEP");
	const dropPerson = seeded.people.get("EXEC-DROP");
	assert.ok(keepPerson && dropPerson);

	const {
		rows: [dropSource],
	} = await pool.query<{ id: string }>(
		"select id from profile_source where person_id=$1 limit 1",
		[dropPerson],
	);
	assert.ok(dropSource);

	const createdList = await commitCommands(ownerActor, "ui", [
		{ kind: "create_list", name: "锁序并发清单", visibility: "private" },
	]);
	assert.equal(createdList.status, "committed");
	const listId = createdList.result.receipts[0]?.listId;
	assert.ok(listId);

	const keepOps = [
		{
			kind: "record_touch" as const,
			personId: keepPerson,
			touch: {
				touched: "2026-01-15",
				intent: "开放可聊" as const,
				nextFollowUp: "2026-01-25",
				notes: "并发写入联系记录",
			},
		},
		{
			kind: "list_upsert_member" as const,
			listId,
			personId: keepPerson,
			note: "保留人选",
		},
	];

	const [keepCommit, singleCommit, dropCommit, synced] = await Promise.all([
		commitCommands(ownerActor, "ui", keepOps, {
			idempotencyKey: "lock-order-keep-1",
		}),
		submitCommand(ownerActor, "ui", {
			kind: "set_owner",
			mutation: { action: "claim", personId: keepPerson },
		}),
		commitCommands(
			ownerActor,
			"ui",
			[
				{
					kind: "record_touch",
					personId: dropPerson,
					touch: {
						touched: "2026-01-15",
						intent: "开放可聊",
						nextFollowUp: "2026-01-25",
						notes: "与删资料并发的联系记录",
					},
				},
			],
			{ idempotencyKey: "lock-order-drop-1" },
		),
		runTask("sync", { trigger: "cli", wait: true }),
		removeSource(OWNER, dropSource.id),
	]);

	assert.equal(synced?.failure, null);
	assert.equal(keepCommit.status, "committed");
	assert.equal(keepCommit.result.applied, 2);
	assert.equal(singleCommit.needsConfirm, false);
	// dropCommit 要么在删资料之前提交成功，要么因资料已删被业务拒绝（均非死锁或未净化崩溃）
	assert.equal(dropCommit.status, "committed");
	assert.equal(
		dropCommit.result.applied + dropCommit.result.failed,
		1,
		"与删资料并发的写操作应明确成功或被业务拒绝",
	);

	// 幂等重放不产生重复写入
	const replayed = await commitCommands(ownerActor, "ui", keepOps, {
		idempotencyKey: "lock-order-keep-1",
	});
	assert.equal(replayed.status, "committed");
	const {
		rows: [touchCount],
	} = await pool.query<{ n: number }>(
		"select count(*)::int as n from person_touch where person_id=$1",
		[keepPerson],
	);
	assert.equal(touchCount?.n, 1, "幂等重放不得写两条联系记录");
});
