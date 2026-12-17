import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, test } from "node:test";
import { answerChat, setup } from "./fixture";

const teardown = await setup({ corpusWriter: true });
after(teardown);
const { runTask } = await import("#/agents/corpus/tasks");
const { pool } = await import("#/platform/db");
const queue = await import("#/capabilities/corpus/work-queue");
const { collect, judged } = await import("#/capabilities/corpus/judgment");
const { guideIdentity } = await import("#/capabilities/corpus/review-guide");
const { solveCorpusQueue } = await import("#/agents/corpus/solver");

async function auditCount(action: string) {
	const { rows } = await pool.query<{ n: number }>(
		"select count(*)::int as n from audit_event where action = $1",
		[action],
	);
	return rows[0]?.n ?? 0;
}

test("内置处理器在进程内直接领题交卷、单步结构化作答，不经 MCP 回环也不跑多步智能体", async () => {
	const source = await readFile("src/agents/corpus/solver.ts", "utf8");
	assert.doesNotMatch(source, /@modelcontextprotocol|runAgent/);
	for (const call of [
		"claimDeriveBatch",
		"claimReviewBatch",
		"runStructured",
		"submitDeriveBatch",
		"submitReviewItem",
	])
		assert.match(source, new RegExp(`\\b${call}\\(`));
});

test("外部领取写读取审计，内置领取不写；两条路径领到同一批，只有内置交卷进回答缓存", async () => {
	Object.assign(process.env, {
		DERIVE_MODE: "external",
		DERIVE_TOKEN: "synthetic-queue-derive",
	});
	try {
		for (const kind of ["sync", "derive"] as const)
			assert.equal((await runTask(kind, { trigger: "cli" }))?.failure, null);
		const claim = queue.deriveClaim.parse({ kind: "extract", limit: 3 });
		const before = await auditCount("derive-read");
		const builtin = await queue.claimDeriveBatch(claim, "builtin");
		assert.equal(await auditCount("derive-read"), before);
		const external = await queue.claimDeriveBatch(claim, "external");
		assert.equal(await auditCount("derive-read"), before + 1);
		assert.deepEqual(builtin, external);
		const [first, second] = builtin.inputs;
		assert.ok(first && second);

		const cached = async () =>
			(await pool.query("select 1 from completion_cache")).rowCount ?? 0;
		const scheduled: string[] = [];
		const onAccepted = async () => {
			scheduled.push("next");
		};
		const answer = (id: number) => ({
			kind: "extract" as const,
			standard: builtin.standard,
			results: [{ id, result: { items: [] } }],
		});
		const cacheBefore = await cached();
		assert.deepEqual(
			await queue.submitDeriveBatch(answer(first.id), { onAccepted }),
			{ results: [{ id: first.id, status: "accepted" }] },
		);
		assert.equal(await cached(), cacheBefore, "外部交卷不写回答缓存");
		assert.deepEqual(
			await queue.submitDeriveBatch(answer(first.id), { onAccepted }),
			{ results: [{ id: first.id, status: "accepted" }] },
		);
		assert.deepEqual(scheduled, ["next"], "重复交同一答案不再安排下一轮");
		await queue.submitDeriveBatch(answer(second.id), { model: "fake" });
		assert.ok((await cached()) > cacheBefore, "内置交卷按模型名写回答缓存");
	} finally {
		delete process.env.DERIVE_MODE;
		delete process.env.DERIVE_TOKEN;
	}
});

test("词表判定：HTTP 只核结构入队，MCP 与内置处理器当场核领域规则", async () => {
	await pool.query("delete from review_word");
	const identity = guideIdentity();
	await collect(pool, identity, [
		{ word: "合成队列甲", people: 1, near: [] },
		{ word: "合成队列乙", people: 1, near: [] },
	]);
	const { words } = await queue.claimReviewBatch(10);
	const byWord = new Map(words.map((w) => [w.word, w.id]));
	const selfReference = (word: string) => ({
		id: byWord.get(word),
		guideIdentity: identity,
		judge: "synthetic",
		judgment: { kind: "同一件事", target: word, why: "无效自指" },
	});
	assert.deepEqual(
		queue.reviewReceipt(
			await queue.submitReviewItem(selfReference("合成队列甲"), "placement"),
		),
		{ status: "invalid", error: "判定不符合当前词和参考词的指南" },
	);
	assert.deepEqual(
		queue.reviewReceipt(
			await queue.submitReviewItem(selfReference("合成队列甲"), "structure"),
		),
		{ accepted: true },
	);

	const restore = answerChat(() => ({
		kind: "自成一项",
		target: "",
		why: "合成判定",
	}));
	try {
		await solveCorpusQueue("review", () => {});
	} finally {
		restore();
	}
	const answers = new Map(
		(await judged(pool, identity)).map((row) => [row.word, row.judge]),
	);
	assert.equal(answers.get("合成队列甲"), "agent:synthetic");
	assert.equal(answers.get("合成队列乙"), `model:${process.env.REVIEW_MODEL}`);
});
