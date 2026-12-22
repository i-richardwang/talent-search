import assert from "node:assert/strict";
import { after, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { recruitingBatch } from "#/capabilities/ingestion/recruiting-contract";
import { addEmployee, OWNER, setup } from "./fixture";

const teardown = await setup();
after(teardown);
// 不配解析模型：解析任务直接按原文连说法，这里只看它和别的写入怎么排队。
for (const key of Object.keys(process.env))
	if (/^(LLM|EXTRACT)_/.test(key)) delete process.env[key];

const { pool } = await import("#/platform/db");
const { phraseExclusiveLock } = await import("#/platform/db/locks");
const { withTransaction } = await import("#/platform/db/transaction");
const { derive } = await import("#/capabilities/corpus/derive");
const { pruneOrphanPhrases } = await import("#/capabilities/corpus/phrases");
const { importRecruitingBatch } = await import(
	"#/capabilities/ingestion/recruiting-import"
);
const { removeSource } = await import("#/capabilities/pool/candidates");
const { runTask } = await import("#/agents/corpus/tasks");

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
