import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { parseQuery } from "#/capabilities/search/query-syntax";
import { queryOfSpec } from "#/kernel/search/compile";
import { type QueryCondition, withOff } from "#/kernel/search/query";
import type { SearchSpec } from "#/kernel/search/spec";
import { lately, sleeper } from "./conditions";
import {
	answering,
	bracesAfterSubmit,
	breakUnderstanding,
	drafted,
	OWNER,
	setup,
	violates,
} from "./fixture";

const teardown = await setup();
after(teardown);

const {
	createTurn,
	deleteSearch,
	listRecent,
	loadThread,
	loadAttempt,
	restartTurn,
} = await import("#/capabilities/search/turn-store");
const { processTurn } = await import("#/agents/search/runner");
const { db, pool } = await import("#/platform/db");
const { searchTurn } = await import("#/platform/db/schema");
const { eq, sql } = await import("drizzle-orm");

async function loadTurn(id: string) {
	return (await loadThread(OWNER, id))?.find((turn) => turn.id === id) ?? null;
}

async function attemptOf(turnId: string) {
	const [row] = await db
		.select({ attempt: searchTurn.attempt })
		.from(searchTurn)
		.where(eq(searchTurn.id, turnId));
	assert.ok(row?.attempt, "说了一句话的一轮带着这一次理解的编号");
	return row.attempt;
}

async function settle(turnId: string) {
	await processTurn(turnId, await attemptOf(turnId));
	const spec = (await loadTurn(turnId))?.spec;
	if (!spec) throw new Error((await loadAttempt(OWNER, turnId))?.fault ?? "");
	return spec;
}

async function retried(turnId: string) {
	assert.ok(await restartTurn(OWNER, turnId), "上一次失败了，可以重试");
	return settle(turnId);
}

const recent = async () => (await listRecent(OWNER, 50)).rows;

const wordsOf = (spec: SearchSpec) =>
	queryOfSpec(spec).conditions.map((c) => c.label);

const contentOf = (list: readonly QueryCondition[]) =>
	list.map(({ id: _id, ...rest }) => rest);
const shapeOf = (spec: SearchSpec) => contentOf(queryOfSpec(spec).conditions);
const expected = (syntax: string) => {
	const asked = parseQuery(syntax);
	return drafted(syntax).map((c, i) =>
		asked[i]?.off ? { ...c, off: "user" } : c,
	);
};

async function sentence(text: string, from?: string) {
	const { turnId } = await createTurn(OWNER, { kind: "sentence", text }, from);
	const spec = await settle(turnId);
	return { turnId, spec, words: wordsOf(spec) };
}

// 先生成对话条件再通过 spec 写入用户停用标记（模型无法产出 off: "user"）。
async function talkedTo(query: string) {
	const root = await sentence(query.replaceAll("~", ""));
	const asked = parseQuery(query);
	const conditions = queryOfSpec(root.spec).conditions.map((c, i) =>
		withOff(c, asked[i]?.off ? "user" : null),
	);
	const { turnId } = await createTurn(
		OWNER,
		{ kind: "spec", spec: { query: { conditions } } },
		root.turnId,
	);
	return turnId;
}

describe("补充需求", () => {
	test("追加等待链尾补全后保留已完成的一轮，不按等待前的状态删除", async () => {
		const root = await sentence("算法");
		const pending = await createTurn(
			OWNER,
			{ kind: "sentence", text: "渠道运营" },
			root.turnId,
		);
		const completed = { conditions: parseQuery("算法, 渠道运营") };
		const writer = await pool.connect();
		let appended: ReturnType<typeof createTurn> | undefined;
		try {
			await writer.query("begin");
			await writer.query(
				"update search_turn set spec = $2, attempt_done = true where id = $1",
				[pending.turnId, JSON.stringify(completed)],
			);
			const { rows: owners } = await writer.query<{ pid: number }>(
				"select pg_backend_pid() as pid",
			);
			appended = createTurn(
				OWNER,
				{ kind: "spec", spec: root.spec },
				root.turnId,
			);
			const deadline = Date.now() + 3000;
			let blocked = false;
			while (Date.now() < deadline) {
				const { rows } = await writer.query<{ blocked: boolean }>(
					"select exists (select 1 from pg_stat_activity where $1 = any(pg_blocking_pids(pid))) as blocked",
					[owners[0]?.pid],
				);
				if (rows[0]?.blocked) {
					blocked = true;
					break;
				}
				await new Promise((resolve) => setTimeout(resolve, 5));
			}
			assert.ok(blocked, "追加已经等待补全事务的行锁");
			await writer.query("commit");
			const next = await appended;
			const thread = await loadThread(OWNER, next.turnId);
			assert.deepEqual(
				thread?.map((turn) => turn.id),
				[root.turnId, pending.turnId, next.turnId],
			);
			assert.deepEqual(thread?.[1]?.spec, completed);
		} finally {
			await writer.query("rollback");
			writer.release();
			await appended;
		}
	});
	test("最近搜索一次任务一行，指向链上最后一轮：待理解的末轮带着处理中的状态和上一轮的条件，同刻记录不改变链序", async () => {
		const first = { conditions: parseQuery("算法") };
		const last = { conditions: parseQuery("算法, 渠道运营") };
		await db.execute(sql`insert into search_turn
			(owner_id, id, root_turn_id, parent_turn_id, raw_text, spec, created_at,
				attempt, attempt_started_at, trace, attempt_done) values
			(${OWNER}, 'recent-Z', 'recent-Z', null, '合成同刻任务', ${JSON.stringify(first)}::jsonb,
				'2020-01-01', 'a-Z', '2020-01-01', '[]', true),
			(${OWNER}, 'recent-Y', 'recent-Z', 'recent-Z', null, ${JSON.stringify(first)}::jsonb,
				'2020-01-01', null, null, null, false),
			(${OWNER}, 'recent-A', 'recent-Z', 'recent-Y', '再加渠道运营', null,
				'2020-01-01', 'a-A', '2020-01-01', '[]', false)`);
		const inChain = async () =>
			(await recent()).find((row) => row.title === "合成同刻任务");
		assert.equal((await inChain())?.turnId, "recent-A");
		assert.deepEqual((await inChain())?.spec, first);
		assert.equal((await inChain())?.status, "failed");
		await db.execute(sql`update search_turn
			set spec = ${JSON.stringify(last)}::jsonb, attempt_done = true
			where id = 'recent-A' and spec is null`);
		assert.equal((await inChain())?.turnId, "recent-A");
		assert.deepEqual((await inChain())?.spec, last);
		assert.equal((await inChain())?.status, null);
	});

	test("第一句话一提交就在最近搜索里：还没理解出来时没有条件、状态是处理中，理解完带上条件", async () => {
		const { turnId } = await createTurn(OWNER, {
			kind: "sentence",
			text: "合成新任务",
		});
		const row = async () => (await recent()).find((r) => r.turnId === turnId);
		assert.deepEqual(
			[(await row())?.title, (await row())?.spec, (await row())?.status],
			["合成新任务", null, "working"],
		);
		await settle(turnId);
		assert.equal((await row())?.status, null);
		assert.ok((await row())?.spec);
	});

	test("一句话作用在上一轮的条件上，链上仍是同一次找人任务", async () => {
		const root = await sentence("算法");
		const child = await sentence("渠道运营", root.turnId);
		assert.deepEqual(child.words, ["算法", "渠道运营"]);
		const thread = await loadThread(OWNER, child.turnId);
		assert.deepEqual(
			thread?.map((t) => t.id),
			[root.turnId, child.turnId],
			"补充需求不开新链：线程是整条链，链头在前",
		);
		assert.deepEqual(
			thread?.[0]?.spec,
			root.spec,
			"上一轮的条件就是这一轮的基线",
		);
	});

	test("理解随这一轮写下开始：步骤和开始的时刻记在记录上，写入后能读回", async () => {
		const { turnId } = await createTurn(OWNER, {
			kind: "sentence",
			text: "算法",
		});
		const started = await loadAttempt(OWNER, turnId);
		assert.deepEqual(
			{ ...started, startedAt: typeof started?.startedAt },
			{
				trace: [],
				startedAt: "number",
				fault: null,
				settled: false,
			},
		);
		await settle(turnId);
		const done = await loadAttempt(OWNER, turnId);
		assert.deepEqual(
			done?.trace.map((step) => step.tool),
			["submit"],
			JSON.stringify(done?.trace),
		);
		assert.equal(done?.settled, true);
		assert.equal(done?.startedAt, started?.startedAt);
		const turn = await loadTurn(turnId);
		assert.deepEqual(turn?.trace, done?.trace);
		assert.equal(turn?.startedAt, done?.startedAt);
		assert.equal(await loadAttempt(OWNER, "nope"), null);
	});

	test("从哪一轮取线程都是整条链；不存在的记录没有线程", async () => {
		const root = await sentence("算法");
		const next = await sentence("渠道运营", root.turnId);
		for (const id of [root.turnId, next.turnId])
			assert.deepEqual(
				(await loadThread(OWNER, id))?.map((t) => t.id),
				[root.turnId, next.turnId],
			);
		assert.equal(await loadThread(OWNER, "nope"), null);
	});

	test("在早先一轮上补充一句：先记一轮恢复那时的条件，话接在最后", async () => {
		const root = await sentence("算法");
		const later = await sentence("渠道运营", root.turnId);
		const { turnId } = await createTurn(
			OWNER,
			{ kind: "sentence", text: "带团队" },
			root.turnId,
		);
		const thread = (await loadThread(OWNER, turnId)) ?? [];
		assert.deepEqual(
			thread.slice(0, 2).map((t) => t.id),
			[root.turnId, later.turnId],
			"后面那一轮还在，没有分出去",
		);
		const [restored, said] = thread.slice(2);
		assert.equal(restored?.said, null, "恢复是一次直接改条件");
		assert.deepEqual(restored?.spec, root.spec);
		assert.equal(said?.id, turnId);
		assert.deepEqual(wordsOf(await settle(turnId)), ["算法", "带团队"]);
	});

	test("同时追加两轮：排队继续，链仍是一条线", async () => {
		const root = await sentence("算法");
		const spec = (q: string) => ({
			kind: "spec" as const,
			spec: { conditions: parseQuery(q) },
		});
		const [a, b] = await Promise.all([
			createTurn(OWNER, spec("+算法"), root.turnId),
			createTurn(OWNER, spec("算法, 后端"), root.turnId),
		]);
		const ids = (await loadThread(OWNER, root.turnId))?.map((t) => t.id);
		assert.equal(ids?.length, 3);
		assert.deepEqual(new Set(ids?.slice(1)), new Set([a.turnId, b.turnId]));
	});

	test("在早先一轮上直接改条件：整张表接在最后，不另记恢复", async () => {
		const root = await sentence("算法");
		const later = await sentence("渠道运营", root.turnId);
		const { turnId } = await createTurn(
			OWNER,
			{ kind: "spec", spec: { conditions: parseQuery("+算法") } },
			root.turnId,
		);
		assert.deepEqual(
			(await loadThread(OWNER, turnId))?.map((t) => t.id),
			[root.turnId, later.turnId, turnId],
		);
	});

	test("模型拿到的是上一轮的整张表，停用的也在里面", async () => {
		const at = await talkedTo("~算法, 渠道运营");
		let seen: QueryCondition[] = [];
		await answering(
			(_text, base) => {
				seen = base as QueryCondition[];
				return { conditions: base, note: null };
			},
			async () => {
				const { turnId } = await createTurn(
					OWNER,
					{ kind: "sentence", text: "就这样" },
					at,
				);
				await settle(turnId);
			},
		);
		assert.deepEqual(contentOf(seen), expected("算法, 渠道运营"));
	});

	test("用户停掉的条件不会因为又说了一句话就复活", async () => {
		const child = await sentence("渠道运营", await talkedTo("~算法"));
		assert.deepEqual(shapeOf(child.spec), expected("~算法, 渠道运营"));
	});

	test("模型按这句话重写了整张表：新表就是新表", async () => {
		const root = await sentence("算法");
		const spec = await answering(
			() => ({ conditions: drafted("产品经理"), note: null }),
			async () => {
				const { turnId } = await createTurn(
					OWNER,
					{ kind: "sentence", text: "换成找产品经理" },
					root.turnId,
				);
				return settle(turnId);
			},
		);
		assert.deepEqual(shapeOf(spec), expected("产品经理"));
	});

	test("没理解出来的最后一轮被下一句取代，不留在链上", async () => {
		const root = await sentence("算法");
		const stuck = await createTurn(
			OWNER,
			{ kind: "sentence", text: "渠道运营" },
			root.turnId,
		);
		const { turnId } = await createTurn(
			OWNER,
			{ kind: "sentence", text: "带团队" },
			stuck.turnId,
		);
		assert.equal(await loadTurn(stuck.turnId), null);
		assert.deepEqual(
			(await loadThread(OWNER, turnId))?.map((t) => t.id),
			[root.turnId, turnId],
		);
		assert.deepEqual(wordsOf(await settle(turnId)), ["算法", "带团队"]);
	});

	test("链头就没理解出来：下一句成了新的链头", async () => {
		const stuck = await createTurn(OWNER, { kind: "sentence", text: "算法" });
		const { turnId } = await createTurn(
			OWNER,
			{ kind: "sentence", text: "渠道运营" },
			stuck.turnId,
		);
		assert.equal(await loadTurn(stuck.turnId), null);
		const turn = await loadTurn(turnId);
		assert.equal(turn?.title, "渠道运营");
		assert.deepEqual(
			(await loadThread(OWNER, turnId))?.map((t) => t.id),
			[turnId],
		);
	});

	test("还没有条件时不能直接改条件", async () => {
		const stuck = await createTurn(OWNER, { kind: "sentence", text: "算法" });
		await assert.rejects(
			createTurn(
				OWNER,
				{ kind: "spec", spec: { conditions: parseQuery("算法") } },
				stuck.turnId,
			),
			/还没有可以修改的搜索条件/,
		);
	});
});

describe("说明", () => {
	test("那句话和可选的回答跟着这一轮写入；回答只是一句话，不带条件", async () => {
		const { turnId } = await createTurn(OWNER, {
			kind: "sentence",
			text: "北京的算法，有潜力",
		});
		await answering(
			() => ({
				conditions: drafted("算法"),
				note: {
					says: "人才库里没有工作地点，也看不出潜力，要不要先看带过团队的？",
					current: "先不管这两条",
					options: [
						{
							label: "带过团队的优先",
							detail: "写过带团队的有两百多位",
						},
						{ label: "先不管这两条", detail: "和现在一样" },
					],
				},
			}),
			() => settle(turnId),
		);
		assert.deepEqual((await loadTurn(turnId))?.notes, {
			says: "人才库里没有工作地点，也看不出潜力，要不要先看带过团队的？",
			choices: {
				current: "先不管这两条",
				others: [{ label: "带过团队的优先", detail: "写过带团队的有两百多位" }],
			},
		});
	});

	test("选一句回答就是把它当下一句话说：记成新的一轮，再理解一遍", async () => {
		const asked = await answering(
			() => ({
				conditions: drafted("算法"),
				note: {
					says: "要不要先看带过团队的？",
					current: "先不管",
					options: [{ label: "带团队", detail: "" }],
				},
			}),
			() => sentence("算法，有潜力"),
		);
		const [answer] =
			(await loadTurn(asked.turnId))?.notes?.choices?.others ?? [];
		assert.ok(answer);
		const next = await sentence(answer.label, asked.turnId);
		assert.deepEqual(next.words, ["算法", "带团队"]);
		const thread = await loadThread(OWNER, next.turnId);
		assert.deepEqual(
			thread?.map((t) => [t.id, t.said]),
			[
				[asked.turnId, "算法，有潜力"],
				[next.turnId, "带团队"],
			],
		);
		assert.equal(thread?.[1]?.notes, null, "上一轮的问话不带到下一轮");
	});

	test("一条都搜不了的话是一个合法的结果：条件为空，那句话在", async () => {
		const { turnId } = await createTurn(OWNER, {
			kind: "sentence",
			text: "北京的",
		});
		const spec = await answering(
			() => ({
				conditions: [],
				note: { says: "人才库里没有工作地点", current: null, options: [] },
			}),
			() => settle(turnId),
		);
		assert.deepEqual(shapeOf(spec), []);
		assert.equal((await loadTurn(turnId))?.notes?.says, "人才库里没有工作地点");
	});

	test("没有可说明的就不落说明", async () => {
		const { turnId } = await sentence("算法");
		assert.equal((await loadTurn(turnId))?.notes, null);
	});
});

describe("直接改条件", () => {
	test("这一轮没有说话；任务标题仍是链头那句", async () => {
		const root = await sentence("算法");
		const tuned = await createTurn(
			OWNER,
			{ kind: "spec", spec: { conditions: parseQuery("+算法") } },
			root.turnId,
		);
		const row = await loadTurn(tuned.turnId);
		assert.equal(row?.said, null);
		assert.equal(row?.title, "算法");
	});
});

describe("任务标题", () => {
	test("最近搜索里一次任务只占一行，停在最后的样子，标题是链头那句", async () => {
		const before = await recent();
		const root = await sentence("产品经理");
		const next = await sentence("渠道运营", root.turnId);

		const rows = (await recent()).filter(
			(r) => !before.some((b) => b.turnId === r.turnId),
		);
		assert.equal(rows.length, 1, "一次找人任务只占一行");
		assert.equal(rows[0]?.turnId, next.turnId, "停在最后的样子上");
		assert.equal(rows[0]?.title, "产品经理");
	});

	test("最近搜索按游标读取，删除或新增记录不会使后续记录错位", async () => {
		const first = await sentence("数据分析");
		const second = await sentence("用户研究");
		const page = await listRecent(OWNER, 1);
		assert.equal(page.rows[0]?.turnId, second.turnId);
		assert.ok(page.next);
		await deleteSearch(OWNER, second.turnId);
		const inserted = await sentence("合成新需求");
		const next = await listRecent(OWNER, 1, page.next);
		assert.equal(next.rows[0]?.turnId, first.turnId);
		assert.ok(!next.rows.some((row) => row.turnId === inserted.turnId));
		assert.ok((next.rows[0]?.ageSeconds ?? -1) >= 0);
		await assert.rejects(listRecent(OWNER, 1, "invalid"), /游标无效/);
	});

	test("关键词搜索没有标题", async () => {
		const { turnId } = await createTurn(OWNER, {
			kind: "spec",
			spec: { conditions: parseQuery("算法") },
		});
		const [row] = (await recent()).filter((r) => r.turnId === turnId);
		assert.equal(row?.title, null);
	});
});

describe("两种搜索各走各的链", () => {
	test("AI 搜索直接清空条件时拒绝追加，原条件仍可修改", async () => {
		const root = await sentence("算法");
		for (const spec of [{ query: { conditions: [] } }, { conditions: [] }]) {
			await assert.rejects(
				createTurn(OWNER, { kind: "spec", spec }, root.turnId),
				/至少保留一条搜索条件/,
			);
		}
		const next = await createTurn(
			OWNER,
			{ kind: "spec", spec: { conditions: parseQuery("+算法") } },
			root.turnId,
		);
		const thread = await loadThread(OWNER, next.turnId);
		assert.deepEqual(
			thread?.map((turn) => turn.id),
			[root.turnId, next.turnId],
		);
		assert.deepEqual(thread?.[0]?.spec, root.spec);
	});

	test("关键词清空后仍在同一条链上，可继续填写", async () => {
		const root = await createTurn(OWNER, {
			kind: "spec",
			spec: { conditions: parseQuery("算法") },
		});
		const empty = await createTurn(
			OWNER,
			{ kind: "spec", spec: { conditions: [] } },
			root.turnId,
		);
		const next = await createTurn(
			OWNER,
			{ kind: "spec", spec: { conditions: parseQuery("运营") } },
			empty.turnId,
		);
		const thread = await loadThread(OWNER, next.turnId);
		assert.deepEqual(
			thread?.map((turn) => turn.id),
			[root.turnId, empty.turnId, next.turnId],
		);
		assert.deepEqual(thread?.[0]?.spec, { conditions: parseQuery("算法") });
		assert.deepEqual(thread?.[1]?.spec, { conditions: [] });
		assert.equal(thread?.[2]?.mode, "keyword");
	});

	test("链头定下种类：有原话是对话，直接是条件是关键词，整条链不变", async () => {
		const talk = await sentence("算法");
		const tuned = await createTurn(
			OWNER,
			{ kind: "spec", spec: { conditions: parseQuery("+算法") } },
			talk.turnId,
		);
		assert.equal((await loadTurn(tuned.turnId))?.mode, "conversation");

		const typed = await createTurn(OWNER, {
			kind: "spec",
			spec: { conditions: parseQuery("算法") },
		});
		const next = await createTurn(
			OWNER,
			{ kind: "spec", spec: { conditions: parseQuery("算法, 渠道运营") } },
			typed.turnId,
		);
		assert.equal((await loadTurn(next.turnId))?.mode, "keyword");
	});

	test("关键词搜索不收一句话的需求", async () => {
		const typed = await createTurn(OWNER, {
			kind: "spec",
			spec: { conditions: parseQuery("算法") },
		});
		await assert.rejects(
			createTurn(OWNER, { kind: "sentence", text: "渠道运营" }, typed.turnId),
			/关键词搜索不收一句话/,
		);
	});

	test("关键词搜索只收框里写得出的条件表", async () => {
		await assert.rejects(
			createTurn(OWNER, {
				kind: "spec",
				spec: { conditions: parseQuery("+算法") },
			}),
			/关键词框里写得出/,
		);
		const typed = await createTurn(OWNER, {
			kind: "spec",
			spec: { conditions: parseQuery("算法") },
		});
		await assert.rejects(
			createTurn(
				OWNER,
				{ kind: "spec", spec: { conditions: parseQuery("~算法") } },
				typed.turnId,
			),
			/关键词框里写得出/,
		);
	});
});

describe("理解失败", () => {
	test("模型报错时不写入，记下原因；重试换一次理解，能成立", async () => {
		const { turnId } = await createTurn(OWNER, {
			kind: "sentence",
			text: "算法",
		});
		const restore = breakUnderstanding();
		try {
			await assert.rejects(settle(turnId), /rejected/);
		} finally {
			restore();
		}
		const failed = await loadTurn(turnId);
		assert.equal(failed?.spec, null);
		assert.equal(failed?.fault, "rejected", "刷新页面读到的是同一个失败");

		await new Promise((resolve) => setTimeout(resolve, 5));
		const spec = await retried(turnId);
		assert.deepEqual(wordsOf(spec), ["算法"]);
		assert.ok(
			((await loadTurn(turnId))?.startedAt ?? 0) > (failed?.startedAt ?? 0),
			"重试从这一次开始的时刻重新计时，不接着失败的那一次",
		);
	});

	test("模型交的提交在对象后面多了右括号：取那个对象照常检查、写入", async () => {
		const restore = bracesAfterSubmit();
		try {
			const { spec } = await sentence("算法");
			assert.deepEqual(shapeOf(spec), expected("算法"));
		} finally {
			restore();
		}
	});

	test("模型给了条件、校验后一个不剩：也是失败，不写入", async () => {
		const { turnId } = await createTurn(OWNER, {
			kind: "sentence",
			text: "算法",
		});
		await assert.rejects(
			answering(
				() => ({
					conditions: [
						{ label: "资深", mode: "exclude", from: "person", where: "true" },
					],
					note: null,
				}),
				() => settle(turnId),
			),
			/unanswered/,
		);
		assert.equal((await loadTurn(turnId))?.spec, null);

		assert.deepEqual(wordsOf(await retried(turnId)), ["算法"]);
	});

	test("条件和说明都空着：没作答，不写入", async () => {
		const { turnId } = await createTurn(OWNER, {
			kind: "sentence",
			text: "算法",
		});
		await assert.rejects(
			answering(
				() => ({ conditions: [], note: null }),
				() => settle(turnId),
			),
			/unanswered/,
		);
		assert.equal((await loadTurn(turnId))?.spec, null);
	});

	test("一部分条件无效也不发布剩余条件，不能静默放宽要求", async () => {
		const { turnId } = await createTurn(OWNER, {
			kind: "sentence",
			text: "算法",
		});
		await assert.rejects(
			answering(
				() => ({
					conditions: [
						{ label: "资深", mode: "exclude", from: "person", where: "true" },
						{ label: " ", mode: "must", from: "experience", where: "true" },
						...drafted("算法"),
					],
					note: null,
				}),
				() => settle(turnId),
			),
			/unanswered/,
		);
		assert.equal((await loadTurn(turnId))?.spec, null);
	});
});

describe("写进记录的是提交检查录取的那份", () => {
	test("次数用完仍有跑不了的条件：条件和说明都不发布", async () => {
		const { turnId } = await createTurn(OWNER, {
			kind: "sentence",
			text: "算法",
		});
		await assert.rejects(
			answering(
				() => ({
					conditions: [...drafted("算法"), sleeper],
					note: {
						says: "要不要只看带过团队的？",
						current: "不限",
						options: [{ label: "只看带过团队的", detail: "" }],
					},
				}),
				() => settle(turnId),
			),
			/unanswered/,
		);
		assert.equal((await loadTurn(turnId))?.spec, null);
		assert.equal((await loadTurn(turnId))?.notes, null);
	});

	test("执行才报错也不能发布，没通过的提交仍记在步骤里", async () => {
		const { turnId } = await createTurn(OWNER, {
			kind: "sentence",
			text: "算法",
		});
		await assert.rejects(
			answering(
				() => ({ conditions: [...drafted("算法"), lately], note: null }),
				() => settle(turnId),
			),
			/unanswered/,
		);
		assert.equal((await loadTurn(turnId))?.spec, null);
		const trace = (await loadTurn(turnId))?.trace ?? [];
		const submits = trace.filter((step) => step.tool === "submit");
		assert.ok(submits.length > 0);
		for (const step of submits)
			assert.deepEqual(
				step.issues,
				// 空库中首次提交同时报「算法」无命中，后续重试不再重复提示。
				submits.indexOf(step) === 0
					? [
							{ kind: "unrunnable", subject: "最近有过绩效" },
							{ kind: "unfound", subject: "算法" },
						]
					: [{ kind: "unrunnable", subject: "最近有过绩效" }],
			);
	});

	test("AI 新条件缺判据不能退化成字面搜索，即使最后一次也不发布", async () => {
		const { turnId } = await createTurn(OWNER, {
			kind: "sentence",
			text: "本人做过算法研发",
		});
		await assert.rejects(
			answering(
				() => ({
					conditions: [
						{
							label: "本人做过算法研发",
							mode: "must",
							from: "experience",
							where: "true",
							seek: { patterns: ["算法"], criterion: "" },
						},
					],
					note: null,
				}),
				() => settle(turnId),
			),
			/unanswered/,
		);
		assert.equal((await loadTurn(turnId))?.spec, null);
	});

	test("条件全都跑不了：按没作答失败，不写入", async () => {
		const { turnId } = await createTurn(OWNER, {
			kind: "sentence",
			text: "算法",
		});
		await assert.rejects(
			answering(
				() => ({ conditions: [sleeper], note: null }),
				() => settle(turnId),
			),
			/unanswered/,
		);
		assert.equal((await loadTurn(turnId))?.spec, null);
	});
});

test("有判据也只编译一次，直接改条件立即生效且不能重试", async () => {
	const root = await sentence("算法");
	const edit = await createTurn(
		OWNER,
		{ kind: "spec", spec: root.spec },
		root.turnId,
	);
	assert.equal(edit.attempt, null);
	assert.equal(await loadAttempt(OWNER, edit.turnId), null);
	assert.equal((await loadTurn(edit.turnId))?.settled, true);
	assert.equal(await restartTurn(OWNER, edit.turnId), null);
	assert.equal(
		(
			await pool.query(
				"select count(*)::int as n from conclusion where kind='assess'",
			)
		).rows[0].n,
		0,
	);
});

describe("一轮只有一次理解", () => {
	test("理解还在跑时点重试：什么都不做", async () => {
		const { turnId } = await createTurn(OWNER, {
			kind: "sentence",
			text: "算法",
		});
		assert.equal(await restartTurn(OWNER, turnId), null);
		await settle(turnId);
		assert.equal(await restartTurn(OWNER, turnId), null, "理解好了也不再开始");
	});

	test("没了的那一次算作失败；重试之后，它写不进来", async () => {
		const { turnId } = await createTurn(OWNER, {
			kind: "sentence",
			text: "算法",
		});
		const lost = await attemptOf(turnId);
		await db
			.update(searchTurn)
			.set({ attemptStartedAt: sql`now() - interval '1 hour'` })
			.where(eq(searchTurn.id, turnId));
		assert.equal((await loadAttempt(OWNER, turnId))?.fault, "broken");

		assert.ok(await restartTurn(OWNER, turnId));
		assert.equal((await loadAttempt(OWNER, turnId))?.fault, null);

		await processTurn(turnId, lost);
		assert.equal((await loadTurn(turnId))?.spec, null, "换掉的那一次没写进来");
		assert.deepEqual(wordsOf(await settle(turnId)), ["算法"]);
	});
});

test("编译开始后九十秒可换发编号", async () => {
	const { turnId } = await createTurn(OWNER, {
		kind: "sentence",
		text: "算法",
	});
	for (const age of [80, 91]) {
		await db
			.update(searchTurn)
			.set({ attemptStartedAt: sql`now()-make_interval(secs=>${age})` })
			.where(eq(searchTurn.id, turnId));
		assert.equal(Boolean(await restartTurn(OWNER, turnId)), age > 90);
	}
});

describe("查询记录状态", () => {
	test("链不分叉：一轮后面至多接一轮", async () => {
		const root = await sentence("算法");
		await sentence("渠道运营", root.turnId);
		await assert.rejects(
			db.insert(searchTurn).values({
				ownerId: OWNER,
				id: "forked_turn",
				rootTurnId: root.turnId,
				parentTurnId: root.turnId,
				rawText: "带团队",
				attempt: "forked_attempt",
				attemptStartedAt: new Date(),
				trace: [],
			}),
			violates("search_turn_line"),
		);
	});

	test("说了话的一轮一定带着处理的编号；编号、开始的时刻和步骤同有同无", async () => {
		const root = await sentence("算法");
		await assert.rejects(
			db.insert(searchTurn).values({
				ownerId: OWNER,
				id: "said_without_attempt",
				rootTurnId: root.turnId,
				rawText: "带团队",
			}),
			violates("search_turn_attempt"),
		);
		await assert.rejects(
			db.insert(searchTurn).values({
				ownerId: OWNER,
				id: "attempt_without_start",
				rootTurnId: root.turnId,
				spec: root.spec,
				attempt: "stray",
				trace: [],
			}),
			violates("search_turn_attempt"),
		);
	});

	test("处理完了：说了话的一轮和条件同时写下，直接改条件的一轮不带处理编号；处理完了的不能再记失败", async () => {
		const root = await sentence("算法");
		const run = {
			attempt: "synthetic",
			attemptStartedAt: new Date(),
			trace: [],
		};
		await assert.rejects(
			db.insert(searchTurn).values({
				ownerId: OWNER,
				id: "said_done_without_spec",
				rootTurnId: root.turnId,
				rawText: "带团队",
				attemptDone: true,
				...run,
			}),
			violates("search_turn_compile_done"),
		);
		await assert.rejects(
			db.insert(searchTurn).values({
				ownerId: OWNER,
				id: "edited_done_without_attempt",
				rootTurnId: root.turnId,
				spec: root.spec,
				attemptDone: true,
			}),
			violates("search_turn_compile_done"),
		);
		await assert.rejects(
			db.insert(searchTurn).values({
				ownerId: OWNER,
				id: "done_and_failed",
				rawText: "算法",
				rootTurnId: root.turnId,
				spec: root.spec,
				attemptDone: true,
				attemptFault: "broken",
				...run,
			}),
			violates("search_turn_failed"),
		);
	});

	test("数据库不接受既没原话也没条件的记录", async () => {
		await assert.rejects(
			db.insert(searchTurn).values({
				ownerId: OWNER,
				id: "invalid_pending_spec",
				rootTurnId: "invalid_pending_spec",
				spec: null,
			}),
			violates("search_turn_state"),
		);
	});
});

describe("删除", () => {
	test("删一行就是删整条链，早先几轮不会留在列表里", async () => {
		const root = await sentence("产品经理");
		const rewritten = await sentence("渠道运营", root.turnId);

		const gone = await deleteSearch(OWNER, rewritten.turnId);
		assert.deepEqual(gone.sort(), [root.turnId, rewritten.turnId].sort());
		assert.equal(await loadTurn(root.turnId), null);
		assert.equal(await loadTurn(rewritten.turnId), null);
		assert.ok(
			!(await recent()).some((r) => r.turnId === root.turnId),
			"链头没有因为末条被删而顶回最近搜索",
		);
	});

	test("不存在的记录：什么都没删", async () => {
		assert.deepEqual(await deleteSearch(OWNER, "no-such-turn"), []);
	});
});

describe("一次找人任务只属于发起它的账号", () => {
	const OTHER = "synthetic-other";
	before(async () => {
		await pool.query(
			`insert into auth_user (id, name, email, username)
			 values ($1, '另一个合成账号', 'other@users.invalid', 'synthetic.other')`,
			[OTHER],
		);
	});

	test("别人的记录和不存在的一样：读不到、接不上、重试不了、删不掉，也不在最近搜索里", async () => {
		const mine = await sentence("算法");
		const failed = await createTurn(
			OWNER,
			{ kind: "sentence", text: "渠道运营" },
			mine.turnId,
		);
		const restore = breakUnderstanding();
		try {
			await processTurn(failed.turnId, await attemptOf(failed.turnId));
		} finally {
			restore();
		}
		assert.equal(await loadAttempt(OTHER, failed.turnId), null);
		assert.equal(await restartTurn(OTHER, failed.turnId), null);
		assert.ok(
			(await loadAttempt(OWNER, failed.turnId))?.fault,
			"别人的重试没有换掉这一次",
		);
		assert.equal(await loadThread(OTHER, mine.turnId), null);
		await assert.rejects(
			createTurn(OTHER, { kind: "sentence", text: "带团队" }, mine.turnId),
			/要修改的查询记录不存在/,
		);
		assert.deepEqual(await deleteSearch(OTHER, mine.turnId), []);
		assert.ok(await loadTurn(mine.turnId), "别人的删除没有删掉它");

		const theirs = await createTurn(OTHER, {
			kind: "spec",
			spec: { conditions: parseQuery("产品经理") },
		});
		const listed = await listRecent(OTHER, 50);
		assert.deepEqual(
			listed.rows.map((row) => row.turnId),
			[theirs.turnId],
		);
		assert.equal(listed.total, 1, "总数也只数自己的");
		assert.ok(!(await recent()).some((row) => row.turnId === theirs.turnId));
	});

	test("链上每一轮的归属都是链头的归属：数据库不接受接到别人链上的一轮", async () => {
		const root = await sentence("算法");
		await assert.rejects(
			db.insert(searchTurn).values({
				ownerId: OTHER,
				id: "grafted_turn",
				rootTurnId: root.turnId,
				parentTurnId: root.turnId,
				spec: { conditions: [] },
			}),
			violates("search_turn_chain"),
		);
	});
});
