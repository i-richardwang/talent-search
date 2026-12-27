import assert from "node:assert/strict";
import { after, before, describe, mock, test } from "node:test";
import { parseQuery } from "#/capabilities/search/query-syntax";
import { UI_ORIGIN } from "#/kernel/audit";
import {
	legacyCondition,
	type QueryCondition,
	type SearchSpec,
	withIds,
	withOff,
} from "#/kernel/search/query";
import type { CompileStreamEvent } from "#/kernel/search/turn";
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
	compileState,
	createTurn,
	deleteSearch,
	listRecent,
	loadThread,
	restartTurn,
} = await import("#/capabilities/search/turn-store");
const { followCompile, launchCompile, stopCompile } = await import(
	"#/agents/search/runner"
);
const searchApi = await import("#/capabilities/search/search");
const { readSearchTurn } = await import("#/capabilities/search/turns");
const { actorOf } = await import("#/platform/auth/access");
const { db, pool } = await import("#/platform/db");
const { searchTurn } = await import("#/platform/db/schema");
const { sql } = await import("drizzle-orm");

const asOwner = actorOf(
	{
		id: OWNER,
		name: "合成账号",
		username: "synthetic.owner",
		role: "user",
		poolAccess: "none",
	},
	{ kind: "session" },
);

async function loadTurn(id: string) {
	return (await loadThread(OWNER, id))?.find((turn) => turn.id === id) ?? null;
}

async function compileOf(turnId: string) {
	const state = await compileState(OWNER, turnId);
	assert.ok(
		state && !state.settled && state.run?.status === "running",
		"说了一句话的一轮带着一次进行中的理解",
	);
	return state.run;
}

async function settle(turnId: string) {
	await launchCompile(await compileOf(turnId));
	const turn = await loadTurn(turnId);
	if (!turn?.spec) throw new Error(turn?.fault ?? "");
	return turn.spec;
}

/** 订阅一轮理解，收齐到结束为止的全部事件。 */
async function streamed(turnId: string, afterSeq = 0, owner = OWNER) {
	const follow = await followCompile(owner, turnId);
	assert.ok(follow);
	const events: [number, CompileStreamEvent][] = [];
	await follow(
		afterSeq,
		(seq, event) => events.push([seq, event]),
		new AbortController().signal,
	);
	return events;
}

async function retried(turnId: string) {
	assert.ok(await restartTurn(OWNER, turnId), "上一次失败了，可以重试");
	return settle(turnId);
}

const recent = () => listRecent(OWNER, 50);

const wordsOf = (spec: SearchSpec) => spec.conditions.map((c) => c.label);

const contentOf = (list: readonly QueryCondition[]) =>
	list.map(({ id: _id, ...rest }) => rest);
const shapeOf = (spec: SearchSpec) => contentOf(spec.conditions);
const expected = (syntax: string) => {
	const written = drafted(syntax);
	return contentOf(parseQuery(syntax)).map((c, i) => ({
		...c,
		...(written[i]?.seek && { seek: written[i].seek }),
	}));
};

async function sentence(text: string, from?: string) {
	const { turnId } = await createTurn(
		OWNER,
		{ kind: "sentence", text },
		UI_ORIGIN,
		from,
	);
	const spec = await settle(turnId);
	return { turnId, spec, words: wordsOf(spec) };
}

// 先生成对话条件再通过 spec 写入用户停用标记（模型无法产出 off: "user"）。
async function talkedTo(query: string) {
	const root = await sentence(query.replaceAll("~", ""));
	const asked = parseQuery(query);
	const conditions = root.spec.conditions.map((c, i) =>
		withOff(c, asked[i]?.off ? "user" : null),
	);
	const { turnId } = await createTurn(
		OWNER,
		{ kind: "spec", spec: { conditions } },
		UI_ORIGIN,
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
			UI_ORIGIN,
			root.turnId,
		);
		const completed = { conditions: parseQuery("算法, 渠道运营") };
		const writer = await pool.connect();
		let appended: ReturnType<typeof createTurn> | undefined;
		try {
			await writer.query("begin");
			await writer.query("update search_turn set spec = $2 where id = $1", [
				pending.turnId,
				JSON.stringify(completed),
			]);
			const { rows: owners } = await writer.query<{ pid: number }>(
				"select pg_backend_pid() as pid",
			);
			appended = createTurn(
				OWNER,
				{ kind: "spec", spec: root.spec },
				UI_ORIGIN,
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
			(owner_id, id, root_turn_id, parent_turn_id, raw_text, spec, created_at, trace) values
			(${OWNER}, 'recent-Z', 'recent-Z', null, '合成同刻任务', ${JSON.stringify(first)}::jsonb,
				'2020-01-01', '[]'),
			(${OWNER}, 'recent-Y', 'recent-Z', 'recent-Z', null, ${JSON.stringify(first)}::jsonb,
				'2020-01-01', null),
			(${OWNER}, 'recent-A', 'recent-Z', 'recent-Y', '再加渠道运营', null,
				'2020-01-01', null)`);
		const inChain = async () =>
			(await recent()).find((row) => row.title === "合成同刻任务");
		assert.equal((await inChain())?.turnId, "recent-A");
		assert.deepEqual((await inChain())?.spec, first);
		assert.equal((await inChain())?.status, "failed", "没有理解在跑");
		await db.execute(sql`insert into run (kind, subject_id, owner_id, lease_until)
			values ('search_compile', 'recent-A', ${OWNER}, now() + interval '1 minute')`);
		assert.equal((await inChain())?.status, "working");
		await db.execute(sql`update search_turn
			set spec = ${JSON.stringify(last)}::jsonb
			where id = 'recent-A' and spec is null`);
		assert.equal((await inChain())?.turnId, "recent-A");
		assert.deepEqual((await inChain())?.spec, last);
		assert.equal((await inChain())?.status, null);
	});

	test("第一句话一提交就在最近搜索里：还没理解出来时没有条件、状态是处理中，理解完带上条件", async () => {
		const { turnId } = await createTurn(
			OWNER,
			{
				kind: "sentence",
				text: "合成新任务",
			},
			UI_ORIGIN,
		);
		const row = async () => (await recent()).find((r) => r.turnId === turnId);
		assert.deepEqual(
			[(await row())?.title, (await row())?.spec, (await row())?.status],
			["合成新任务", null, "working"],
		);
		const unready = await readSearchTurn(asOwner, turnId, 10);
		assert.equal(unready.status, "working");
		assert.ok(
			!("total" in unready) && !("people" in unready),
			"条件还没整理出来，不能报成 0 人",
		);
		await settle(turnId);
		const ready = await readSearchTurn(asOwner, turnId, 10);
		assert.equal(ready.status, "ready");
		assert.ok("total" in ready);
		assert.equal(typeof ready.total, "number");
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

	test("理解随这一轮写下开始：步骤逐条推给订阅方，理解完随条件一起写下，之后再订阅只收到结束", async () => {
		const { turnId, compile } = await createTurn(
			OWNER,
			{
				kind: "sentence",
				text: "算法",
			},
			UI_ORIGIN,
		);
		assert.ok(compile);
		const started = await loadTurn(turnId);
		assert.deepEqual(
			{
				trace: started?.trace,
				startedAt: typeof started?.startedAt,
				fault: started?.fault,
				settled: started?.settled,
			},
			{ trace: [], startedAt: "number", fault: null, settled: false },
		);
		const [live] = await Promise.all([
			streamed(turnId),
			launchCompile(compile),
		]);
		assert.deepEqual(
			live.map(([, event]) =>
				event.type === "step" ? event.step.tool : event.type,
			),
			["submit", "settled"],
			JSON.stringify(live),
		);
		assert.deepEqual(
			live.map(([seq]) => seq),
			[1, 2],
			"事件按序号递增，断线后凭它续读",
		);
		const done = await loadTurn(turnId);
		assert.deepEqual(
			done?.trace?.map((step) => step.tool),
			["submit"],
		);
		assert.equal(done?.settled, true);
		assert.equal(done?.startedAt, started?.startedAt);
		assert.deepEqual(
			await streamed(turnId, 1),
			[[2, { type: "settled" }]],
			"理解完之后带着读到的序号再来，只补上结束",
		);
		assert.equal(await followCompile(OWNER, "nope"), null);
	});

	test("理解到一半点停止：模型调用被掐断，这一轮记成已停止，可以重试", async () => {
		const { turnId, compile } = await createTurn(
			OWNER,
			{
				kind: "sentence",
				text: "算法",
			},
			UI_ORIGIN,
		);
		assert.ok(compile);
		let asked = () => {};
		const reached = new Promise<void>((resolve) => {
			asked = resolve;
		});
		const original = globalThis.fetch;
		globalThis.fetch = ((_url: unknown, init?: RequestInit) => {
			asked();
			return new Promise((_resolve, reject) => {
				init?.signal?.addEventListener("abort", () =>
					reject(init.signal?.reason),
				);
			});
		}) as typeof fetch;
		try {
			const running = launchCompile(compile);
			const events = streamed(turnId);
			await reached;
			assert.equal(await stopCompile(OWNER, turnId), true);
			assert.equal(await running, false);
			assert.deepEqual(
				(await events).map(([, event]) => event),
				[{ type: "failed", fault: "stopped" }],
			);
		} finally {
			globalThis.fetch = original;
		}
		assert.equal((await loadTurn(turnId))?.fault, "stopped");
		assert.equal(
			await stopCompile(OWNER, turnId),
			false,
			"已经停了，没有可停的",
		);
		assert.deepEqual(wordsOf(await retried(turnId)), ["算法"]);
	});

	test("没理解完时留一行日志：超时、出错与停止各归各的，日志里没有需求原话", async () => {
		const said = "合成某甲那样的算法专家";
		const original = globalThis.fetch;
		const hang = ((_url: unknown, init?: RequestInit) =>
			new Promise((_resolve, reject) =>
				init?.signal?.addEventListener("abort", () =>
					reject(init.signal?.reason),
				),
			)) as typeof fetch;
		const { mock: logged } = mock.method(console, "error", () => {});
		const attempt = async (reply: typeof fetch, signal?: AbortSignal) => {
			const { turnId, compile } = await createTurn(
				OWNER,
				{ kind: "sentence", text: said },
				UI_ORIGIN,
			);
			assert.ok(compile);
			logged.resetCalls();
			globalThis.fetch = reply;
			assert.equal(await launchCompile(compile, { signal }), false);
			const lines = logged.calls.map((call) => call.arguments);
			assert.doesNotMatch(JSON.stringify(lines), /合成某甲/);
			return {
				fault: (await loadTurn(turnId))?.fault,
				lines,
				head: { turnId, runId: compile.id },
			};
		};
		try {
			process.env.LLM_UNDERSTAND_TIMEOUT_MS = "100";
			const slow = await attempt(hang);
			assert.equal(slow.fault, "timeout");
			assert.deepEqual(slow.lines, [
				["搜索理解未完成", { ...slow.head, fault: "timeout" }],
			]);
			delete process.env.LLM_UNDERSTAND_TIMEOUT_MS;

			const outer = await attempt(hang, AbortSignal.timeout(100));
			assert.equal(outer.fault, "timeout", "助手那一轮到点，不是有人点了停止");
			assert.equal(outer.lines.length, 1);

			const stop = new AbortController();
			const stopped = await attempt(
				((url: unknown, init?: RequestInit) => {
					queueMicrotask(() => stop.abort());
					return hang(url as string, init);
				}) as typeof fetch,
				stop.signal,
			);
			assert.equal(stopped.fault, "stopped");
			assert.deepEqual(stopped.lines, [], "自己停的不算出错");

			const broken = await attempt((async () => {
				throw new Error(`failed query params: ${said}`);
			}) as unknown as typeof fetch);
			assert.equal(broken.fault, "broken");
			assert.partialDeepStrictEqual(broken.lines, [
				["搜索理解未完成", { ...broken.head, fault: "broken" }],
			]);
			assert.match(JSON.stringify(broken.lines), /"name":"Error".*turn\.test/);
		} finally {
			delete process.env.LLM_UNDERSTAND_TIMEOUT_MS;
			globalThis.fetch = original;
			logged.restore();
		}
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
			UI_ORIGIN,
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
			createTurn(OWNER, spec("+算法"), UI_ORIGIN, root.turnId),
			createTurn(OWNER, spec("算法, 后端"), UI_ORIGIN, root.turnId),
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
			UI_ORIGIN,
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
					UI_ORIGIN,
					at,
				);
				await settle(turnId);
			},
		);
		assert.deepEqual(contentOf(seen), drafted("算法, 渠道运营"));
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
					UI_ORIGIN,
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
			UI_ORIGIN,
			root.turnId,
		);
		const { turnId } = await createTurn(
			OWNER,
			{ kind: "sentence", text: "带团队" },
			UI_ORIGIN,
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
		const stuck = await createTurn(
			OWNER,
			{ kind: "sentence", text: "算法" },
			UI_ORIGIN,
		);
		const { turnId } = await createTurn(
			OWNER,
			{ kind: "sentence", text: "渠道运营" },
			UI_ORIGIN,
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

	test("第一句话没理解出来，改用关键词：填的条件取代它，成了新的链头", async () => {
		const stuck = await createTurn(
			OWNER,
			{ kind: "sentence", text: "算法" },
			UI_ORIGIN,
		);
		const spec = { conditions: parseQuery("算法") };
		const { turnId } = await createTurn(
			OWNER,
			{ kind: "spec", spec },
			UI_ORIGIN,
			stuck.turnId,
		);
		assert.deepEqual(
			(await loadThread(OWNER, turnId))?.map((t) => [t.id, t.spec]),
			[[turnId, spec]],
		);
	});
});

describe("说明", () => {
	test("那句话和可选的回答跟着这一轮写入；回答只是一句话，不带条件", async () => {
		const { turnId } = await createTurn(
			OWNER,
			{
				kind: "sentence",
				text: "北京的算法，有潜力",
			},
			UI_ORIGIN,
		);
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
		const { turnId } = await createTurn(
			OWNER,
			{
				kind: "sentence",
				text: "北京的",
			},
			UI_ORIGIN,
		);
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
			UI_ORIGIN,
			root.turnId,
		);
		const row = await loadTurn(tuned.turnId);
		assert.equal(row?.said, null);
		assert.equal(row?.title, "算法");
	});
});

describe("旧条件换不成现在的写法", () => {
	const legacy = withIds([
		legacyCondition({ id: "old", label: "校名很长", from: "person" }),
	]);
	const opened = async () =>
		(
			await createTurn(
				OWNER,
				{
					kind: "spec",
					spec: { conditions: legacy },
				},
				UI_ORIGIN,
			)
		).turnId;
	const outcomeOf = async (turnId: string) => {
		const turn = await loadTurn(turnId);
		assert.ok(turn?.spec);
		return searchApi.search(turn.spec, turnId);
	};

	test("整次搜索只剩旧条件也打得开：不报假 0 人，说得出是旧条件停用了，不当成没有要求列出所有人", async () => {
		const turnId = await opened();
		const outcome = await outcomeOf(turnId);
		assert.deepEqual(outcome, {
			order: "unlisted",
			reason: { kind: "allLegacy" },
		});
		assert.deepEqual((await loadTurn(turnId))?.spec, { conditions: legacy });
		const read = await readSearchTurn(asOwner, turnId, 10);
		assert.equal("total" in read, false);
		assert.equal("people" in read, false);
		assert.deepEqual(read.conditions, []);
		assert.ok("problem" in read);
		assert.match(read.problem, /旧搜索条件已停用/);
	});

	test("没有条件或条件全停用时，readSearchTurn 同样说明未执行，不报 total: 0", async () => {
		const emptyTurn = await answering(
			() => ({
				conditions: [],
				note: { says: "人才库里没有工作地点", current: null, options: [] },
			}),
			async () => {
				const { turnId } = await createTurn(
					OWNER,
					{ kind: "sentence", text: "只看在北京的" },
					UI_ORIGIN,
				);
				await settle(turnId);
				return turnId;
			},
		);
		const [one] = parseQuery("推荐");
		assert.ok(one);
		const { turnId: offTurn } = await createTurn(
			OWNER,
			{ kind: "spec", spec: { conditions: [{ ...one, off: "user" }] } },
			UI_ORIGIN,
		);
		for (const [turnId, expected] of [
			[emptyTurn, /当前没有搜索条件/],
			[offTurn, /搜索条件都已停用/],
		] as const) {
			const read = await readSearchTurn(asOwner, turnId, 10);
			assert.equal("total" in read, false);
			assert.equal("people" in read, false);
			assert.ok("problem" in read);
			assert.match(read.problem, expected);
		}
	});

	test("接着说一句话：没提到的旧条件留着，按它的编号重新写的换下它", async () => {
		const say = (conditions: unknown[], from: string) =>
			answering(
				() => ({ conditions, note: null }),
				async () => {
					const { turnId } = await createTurn(
						OWNER,
						{ kind: "sentence", text: "重新整理" },
						UI_ORIGIN,
						from,
					);
					return { turnId, spec: await settle(turnId) };
				},
			);
		const kept = await say(drafted("算法"), await opened());
		assert.deepEqual(
			kept.spec.conditions.map((c) => [c.label, c.off]),
			[
				["算法", undefined],
				["校名很长", "legacy"],
			],
		);
		const [rewritten] = drafted("渠道运营");
		const replaced = await say([{ ...rewritten, id: "old" }], kept.turnId);
		assert.deepEqual(
			replaced.spec.conditions.map((c) => [c.id, c.label, c.off]),
			[["old", "渠道运营", undefined]],
		);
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

	test("没有说过话的搜索没有标题", async () => {
		const { turnId } = await createTurn(
			OWNER,
			{
				kind: "spec",
				spec: { conditions: parseQuery("算法") },
			},
			UI_ORIGIN,
		);
		const [row] = (await recent()).filter((r) => r.turnId === turnId);
		assert.equal(row?.title, null);
	});
});

describe("关键词和说话写的是同一种搜索", () => {
	const typedIn = (syntax: string, from?: string) =>
		createTurn(
			OWNER,
			{ kind: "spec", spec: { conditions: parseQuery(syntax) } },
			UI_ORIGIN,
			from,
		);

	test("关键词起头，接着说一句话：在填好的条件上补充，仍是同一条链", async () => {
		const typed = await typedIn("算法");
		const said = await sentence("渠道运营", typed.turnId);
		assert.deepEqual(said.words, ["算法", "渠道运营"]);
		assert.equal(
			said.spec.conditions[0]?.id,
			parseQuery("算法")[0]?.id,
			"填的那条原样留着",
		);
		const thread = await loadThread(OWNER, said.turnId);
		assert.deepEqual(
			thread?.map((turn) => [turn.id, turn.said]),
			[
				[typed.turnId, null],
				[said.turnId, "渠道运营"],
			],
		);
	});

	test("说话起头，再逐项添加条件，然后又说一句", async () => {
		const root = await sentence("算法");
		const { turnId } = await createTurn(
			OWNER,
			{
				kind: "spec",
				spec: {
					conditions: [
						...root.spec.conditions,
						...parseQuery("school:合成大学"),
					],
				},
			},
			UI_ORIGIN,
			root.turnId,
		);
		const said = await sentence("带团队", turnId);
		assert.deepEqual(said.words, ["算法", "学校 · 合成大学", "带团队"]);
	});

	test("加分、停用的条件也可以直接起头", async () => {
		const { turnId } = await typedIn("算法,~+带团队");
		assert.deepEqual((await loadTurn(turnId))?.spec, {
			conditions: parseQuery("算法,~+带团队"),
		});
	});

	test("怎么起头都不能清空条件，原条件仍可修改", async () => {
		await assert.rejects(typedIn(""), /至少保留一条搜索条件/);
		for (const root of [await typedIn("算法"), await sentence("算法")]) {
			await assert.rejects(typedIn("", root.turnId), /至少保留一条搜索条件/);
			const next = await typedIn("+算法", root.turnId);
			assert.deepEqual(
				(await loadThread(OWNER, next.turnId))?.map((turn) => turn.id),
				[root.turnId, next.turnId],
			);
		}
	});
});

describe("理解失败", () => {
	test("模型报错时不写入，记下原因；重试换一次理解，能成立", async () => {
		const { turnId } = await createTurn(
			OWNER,
			{
				kind: "sentence",
				text: "算法",
			},
			UI_ORIGIN,
		);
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
		const { turnId } = await createTurn(
			OWNER,
			{
				kind: "sentence",
				text: "算法",
			},
			UI_ORIGIN,
		);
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
		const { turnId } = await createTurn(
			OWNER,
			{
				kind: "sentence",
				text: "算法",
			},
			UI_ORIGIN,
		);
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
		const { turnId } = await createTurn(
			OWNER,
			{
				kind: "sentence",
				text: "算法",
			},
			UI_ORIGIN,
		);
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
		const { turnId } = await createTurn(
			OWNER,
			{
				kind: "sentence",
				text: "算法",
			},
			UI_ORIGIN,
		);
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
		const { turnId } = await createTurn(
			OWNER,
			{
				kind: "sentence",
				text: "算法",
			},
			UI_ORIGIN,
		);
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
		const { turnId } = await createTurn(
			OWNER,
			{
				kind: "sentence",
				text: "本人做过算法研发",
			},
			UI_ORIGIN,
		);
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
		const { turnId } = await createTurn(
			OWNER,
			{
				kind: "sentence",
				text: "算法",
			},
			UI_ORIGIN,
		);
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
		UI_ORIGIN,
		root.turnId,
	);
	assert.equal(edit.compile, null);
	assert.deepEqual(await compileState(OWNER, edit.turnId), { settled: true });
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
		const { turnId } = await createTurn(
			OWNER,
			{
				kind: "sentence",
				text: "算法",
			},
			UI_ORIGIN,
		);
		assert.equal(await restartTurn(OWNER, turnId), null);
		await settle(turnId);
		assert.equal(await restartTurn(OWNER, turnId), null, "理解好了也不再开始");
	});

	test("持有这次理解的进程没了：租约过期前不能重试，过期后读出来就是没完成，重试之后它写不进来", async () => {
		const { turnId, compile: lost } = await createTurn(
			OWNER,
			{
				kind: "sentence",
				text: "算法",
			},
			UI_ORIGIN,
		);
		assert.ok(lost);
		assert.equal(await restartTurn(OWNER, turnId), null, "租约还在，不换");
		await pool.query(
			"update run set lease_until = now() - interval '1 second' where id = $1",
			[lost.id],
		);
		assert.equal((await loadTurn(turnId))?.fault, "broken");
		assert.deepEqual(
			(await streamed(turnId)).map(([, event]) => event),
			[{ type: "failed", fault: "broken" }],
		);
		assert.equal(
			(await pool.query("select status from run where id = $1", [lost.id]))
				.rows[0].status,
			"running",
			"读取不改库",
		);

		assert.ok(await restartTurn(OWNER, turnId));
		assert.equal((await loadTurn(turnId))?.fault, null);
		assert.deepEqual(
			(
				await pool.query(
					"select status, error from run where subject_id = $1 order by created_at",
					[turnId],
				)
			).rows,
			[
				{ status: "failed", error: "interrupted" },
				{ status: "running", error: null },
			],
			"开始下一次时才把过期的那一次记成中断",
		);

		assert.equal(await launchCompile(lost), false);
		assert.equal((await loadTurn(turnId))?.spec, null, "换掉的那一次没写进来");
		assert.deepEqual(wordsOf(await settle(turnId)), ["算法"]);
	});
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
			}),
			violates("search_turn_line"),
		);
	});

	test("理解过程只随理解完的一句话写下：没理解完的和直接改条件的一轮都不带", async () => {
		const root = await sentence("算法");
		await assert.rejects(
			db.insert(searchTurn).values({
				ownerId: OWNER,
				id: "trace_before_settled",
				rootTurnId: "trace_before_settled",
				rawText: "带团队",
				trace: [],
			}),
			violates("search_turn_settled_trace"),
		);
		await assert.rejects(
			db.insert(searchTurn).values({
				ownerId: OWNER,
				id: "trace_on_edit",
				rootTurnId: "trace_on_edit",
				spec: root.spec,
				trace: [],
			}),
			violates("search_turn_settled_trace"),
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
			UI_ORIGIN,
			mine.turnId,
		);
		const restore = breakUnderstanding();
		try {
			assert.ok(failed.compile);
			await launchCompile(failed.compile);
		} finally {
			restore();
		}
		assert.equal(await followCompile(OTHER, failed.turnId), null);
		assert.equal(await stopCompile(OTHER, failed.turnId), false);
		assert.equal(await restartTurn(OTHER, failed.turnId), null);
		assert.ok(
			(await loadTurn(failed.turnId))?.fault,
			"别人的重试没有换掉这一次",
		);
		assert.equal(await loadThread(OTHER, mine.turnId), null);
		await assert.rejects(
			createTurn(
				OTHER,
				{ kind: "sentence", text: "带团队" },
				UI_ORIGIN,
				mine.turnId,
			),
			/要修改的查询记录不存在/,
		);
		assert.deepEqual(await deleteSearch(OTHER, mine.turnId), []);
		assert.ok(await loadTurn(mine.turnId), "别人的删除没有删掉它");

		const theirs = await createTurn(
			OTHER,
			{
				kind: "spec",
				spec: { conditions: parseQuery("产品经理") },
			},
			UI_ORIGIN,
		);
		assert.deepEqual(
			(await listRecent(OTHER, 50)).map((row) => row.turnId),
			[theirs.turnId],
		);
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

	test("settleCompile 在存储边界按 private_terms 自动补齐 assessmentMask", async () => {
		const { settleCompile } = await import("#/capabilities/search/turn-store");
		const { assessmentSpec } = await import("#/capabilities/search/verdict");
		const terms = ["合成受保护词"];
		const created = await createTurn(
			OWNER,
			{ kind: "sentence", text: "算法" },
			UI_ORIGIN,
			undefined,
			terms,
		);
		assert.ok(created.compile);
		const rawSpec: SearchSpec = { conditions: parseQuery("算法") };
		assert.equal(rawSpec.assessmentMask, undefined);
		assert.equal(
			await settleCompile(created.compile, { spec: rawSpec }, []),
			true,
		);
		const settled = await loadTurn(created.turnId);
		assert.deepEqual(settled?.spec, assessmentSpec(rawSpec, terms));
		assert.ok(settled?.spec?.assessmentMask);
	});
});
