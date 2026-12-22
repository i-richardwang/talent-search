import assert from "node:assert/strict";
import { after, describe, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import type { RunEvent } from "#/kernel/run";
import { OWNER, setup } from "./fixture";

const teardown = await setup();
after(teardown);

const {
	abortHeldRuns,
	appendRunEvent,
	effectiveStatus,
	finishRun,
	followRun,
	holdRun,
	readRun,
	readRunEvents,
	requestCancelRun,
	RunCapExceeded,
	RunConflict,
	RunShutdown,
	startRun,
} = await import("#/platform/db/run");
const { db, pool } = await import("#/platform/db");

let serial = 0;
const subject = () => `run-subject-${++serial}`;
const compile = (subjectId: string) =>
	startRun({ kind: "search_compile", subjectId, ownerId: OWNER });

async function expire(runId: string) {
	await pool.query(
		"update run set lease_until = now() - interval '1 second' where id = $1",
		[runId],
	);
}

/** 订阅到结束为止，收下 afterSeq 之后的全部事件。 */
async function followed(runId: string, afterSeq = 0) {
	const events: RunEvent[] = [];
	await followRun(
		runId,
		afterSeq,
		(event) => events.push(event),
		new AbortController().signal,
	);
	return events;
}

describe("同一对象同时只有一次运行", () => {
	test("在跑的时候再开始被拒绝，结束之后可以再开始；别的对象互不相干", async () => {
		const id = subject();
		const first = await compile(id);
		await assert.rejects(compile(id), RunConflict);
		assert.ok(await compile(subject()));
		assert.equal(await finishRun(first.id, { status: "done" }), true);
		assert.equal(
			await finishRun(first.id, { status: "failed", error: "晚到" }),
			false,
			"已经结束的不能再改结果",
		);
		assert.notEqual((await compile(id)).id, first.id);
	});

	test("每个账号同类运行有上限：到了上限不再开始，结束或过期一个之后放行", async () => {
		const owner = "run-cap-owner";
		await pool.query(
			"insert into auth_user (id, name, email, username) values ($1, '合成上限账号', 'cap@users.invalid', 'run.cap')",
			[owner],
		);
		const start = () =>
			db.transaction((tx) =>
				startRun(
					{
						kind: "copilot",
						subjectId: subject(),
						ownerId: owner,
						maxActivePerOwner: 2,
					},
					tx,
				),
			);
		const [one, two] = [await start(), await start()];
		await assert.rejects(start(), RunCapExceeded);
		const racing = await Promise.allSettled([start(), start(), start()]);
		assert.equal(
			racing.filter((r) => r.status === "fulfilled").length,
			0,
			"同时来的也过不了上限",
		);
		await finishRun(one.id, { status: "done" });
		const third = await start();
		await assert.rejects(start(), RunCapExceeded);
		await expire(two.id);
		assert.ok(await start(), "租约过期的不占名额");
		await finishRun(third.id, { status: "stopped" });
	});
});

describe("服务退出", () => {
	test("本进程持有的运行都被中止，等它们写下结束状态；不肯收尾的到时限就不等了", async () => {
		const tidy = holdRun(await compile(subject()));
		tidy.signal.addEventListener("abort", () => {
			void sleep(30).then(() => finishRun(tidy.id, { status: "stopped" }));
		});
		await abortHeldRuns();
		assert.ok(tidy.signal.reason instanceof RunShutdown);
		assert.equal((await readRun(tidy.id))?.status, "stopped");

		const stuck = holdRun(await compile(subject()));
		await abortHeldRuns(20);
		assert.equal(stuck.signal.aborted, true);
		assert.equal((await readRun(stuck.id))?.status, "running");
		await finishRun(stuck.id, { status: "stopped" });
		await abortHeldRuns();
	});
});

describe("租约", () => {
	test("租约过期的运行读出来是中断，读取不改库；再开始时才记下中断并补上结束事件", async () => {
		const id = subject();
		const lost = await compile(id);
		await expire(lost.id);
		const seen = await readRun(lost.id);
		assert.ok(seen);
		assert.deepEqual(effectiveStatus(seen), {
			status: "failed",
			error: "interrupted",
		});
		assert.deepEqual(await followed(lost.id), [
			{
				seq: 1,
				type: "failed",
				payload: { error: "interrupted", result: null },
			},
		]);
		assert.equal((await readRun(lost.id))?.status, "running");
		assert.deepEqual(await readRunEvents(lost.id), []);

		const next = await compile(id);
		assert.equal((await readRun(lost.id))?.status, "failed");
		assert.deepEqual(await readRunEvents(lost.id), [
			{ seq: 1, type: "failed", payload: { error: "interrupted" } },
		]);
		assert.equal(
			await finishRun(lost.id, { status: "done" }),
			false,
			"被接替的那一次写不进结果",
		);
		assert.equal(await finishRun(next.id, { status: "done" }), true);
	});

	test("持有运行的进程定时续租；别处提出取消或运行被接替时，续租发现后中止手上的工作", async () => {
		const cancelled = holdRun(await compile(subject()), { beatMs: 20 });
		const before = await pool.query<{ lease: Date }>(
			"select lease_until as lease from run where id = $1",
			[cancelled.id],
		);
		await sleep(80);
		const renewed = await pool.query<{ lease: Date }>(
			"select lease_until as lease from run where id = $1",
			[cancelled.id],
		);
		assert.ok(
			(renewed.rows[0]?.lease ?? 0) > (before.rows[0]?.lease ?? 0),
			"租约在往后延",
		);
		assert.equal(cancelled.signal.aborted, false);
		// 直接改库：取消是别的实例提出来的，本进程只能靠续租知道。
		await pool.query(
			"update run set cancel_requested_at = now() where id = $1",
			[cancelled.id],
		);
		await sleep(80);
		assert.equal(cancelled.signal.aborted, true);
		await finishRun(cancelled.id, { status: "stopped" });

		const id = subject();
		const replaced = holdRun(await compile(id), { beatMs: 20 });
		await expire(replaced.id);
		await pool.query(
			"update run set status = 'failed', error = 'interrupted', finished_at = now() where id = $1",
			[replaced.id],
		);
		await sleep(80);
		assert.equal(replaced.signal.aborted, true);
		await finishRun(replaced.id, { status: "done" });
	});

	test("取消只认本人在跑的运行：本进程持有的当场中止，别人的和已结束的不动", async () => {
		const id = subject();
		const run = holdRun(await compile(id));
		assert.equal(
			await requestCancelRun({
				kind: "search_compile",
				subjectId: id,
				ownerId: "someone-else",
			}),
			false,
		);
		assert.equal(run.signal.aborted, false);
		assert.equal(
			await requestCancelRun({
				kind: "search_compile",
				subjectId: id,
				ownerId: OWNER,
			}),
			true,
		);
		assert.equal(run.signal.aborted, true);
		await finishRun(run.id, { status: "stopped" });
		assert.equal(
			await requestCancelRun({
				kind: "search_compile",
				subjectId: id,
				ownerId: OWNER,
			}),
			false,
		);
	});
});

describe("事件", () => {
	test("事件按序号只追加；订阅方凭收到的序号续读，结束事件与结果一起落定", async () => {
		const run = holdRun(await compile(subject()), { flushMs: 10 });
		const live = followed(run.id);
		appendRunEvent(run.id, "step", { n: 1 });
		appendRunEvent(run.id, "step", { n: 2 });
		await sleep(40);
		assert.deepEqual(
			(await readRunEvents(run.id)).map((e) => e.seq),
			[1, 2],
			"没结束时事件已经成批落库，别的实例读得到",
		);
		const late = followed(run.id, 1);
		appendRunEvent(run.id, "step", { n: 3 });
		await finishRun(run.id, { status: "done", result: { ok: true } });
		const all = [
			{ seq: 1, type: "step", payload: { n: 1 } },
			{ seq: 2, type: "step", payload: { n: 2 } },
			{ seq: 3, type: "step", payload: { n: 3 } },
			{ seq: 4, type: "done", payload: { error: null, result: { ok: true } } },
		];
		assert.deepEqual(await live, all);
		assert.deepEqual(await late, all.slice(1), "从第 1 条之后续读，不重不漏");
		assert.deepEqual(await followed(run.id, 3), all.slice(3));
		assert.deepEqual(await followed(run.id, 4), []);
		assert.deepEqual(await readRunEvents(run.id), all);
		assert.deepEqual((await readRun(run.id))?.result, { ok: true });
		assert.throws(
			() => appendRunEvent(run.id, "step", {}),
			/不在本进程/,
			"结束之后不能再追加",
		);
	});

	test("收尾时清掉过程事件的运行只留结束事件，序号仍在订阅方收到过的之后", async () => {
		const run = holdRun(await compile(subject()), { flushMs: 10 });
		appendRunEvent(run.id, "text", "一");
		appendRunEvent(run.id, "text", "二");
		const live = followed(run.id);
		await finishRun(run.id, {
			status: "done",
			compact: true,
			payload: { type: "result" },
		});
		assert.deepEqual(
			(await live).map((e) => [e.seq, e.type]),
			[
				[1, "text"],
				[2, "text"],
				[3, "done"],
			],
		);
		const kept = [{ seq: 3, type: "done", payload: { type: "result" } }];
		assert.deepEqual(await readRunEvents(run.id), kept);
		assert.deepEqual(await followed(run.id, 2), kept);
	});

	test("结果与业务数据同一事务落定：业务写入失败时运行还在跑，事件一条不丢", async () => {
		const run = holdRun(await compile(subject()), { flushMs: 10 });
		appendRunEvent(run.id, "step", { n: 1 });
		await assert.rejects(
			finishRun(run.id, {
				status: "done",
				within: async () => {
					throw new Error("合成业务失败");
				},
			}),
			/合成业务失败/,
		);
		assert.equal((await readRun(run.id))?.status, "running");
		appendRunEvent(run.id, "step", { n: 2 });
		assert.equal(
			await finishRun(run.id, { status: "failed", error: "合成业务失败" }),
			true,
		);
		assert.deepEqual(
			(await readRunEvents(run.id)).map((e) => e.type),
			["step", "step", "failed"],
		);
	});

	test("运行在别的实例上：订阅方轮询库里新增的事件，一直读到结束", async () => {
		const run = await compile(subject());
		const reading = followed(run.id);
		await pool.query(
			`insert into run_event (run_id, seq, type, payload) values ($1, 1, 'step', '{"n":1}')`,
			[run.id],
		);
		await sleep(50);
		await pool.query(
			`with done as (update run set status = 'done', finished_at = now() where id = $1 returning id)
			 insert into run_event (run_id, seq, type, payload) select id, 2, 'done', '{}' from done`,
			[run.id],
		);
		assert.deepEqual(
			(await reading).map((e) => [e.seq, e.type]),
			[
				[1, "step"],
				[2, "done"],
			],
		);
	});
});
