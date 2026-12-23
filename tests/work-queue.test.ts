import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, test } from "node:test";
import { answerChat, seed, setup } from "./fixture";

const teardown = await setup();
after(teardown);
const { runTask } = await import("#/agents/corpus/tasks");
const { pool } = await import("#/platform/db");
const queue = await import("#/capabilities/corpus/work-queue");
const { collect, judged } = await import("#/capabilities/corpus/judgment");
const { reviewVersion } = await import("#/capabilities/corpus/review-guide");
const { corpusSolver } = await import("#/agents/corpus/solver");

async function auditCount(action: string) {
	const { rows } = await pool.query<{ n: number }>(
		"select count(*)::int as n from audit_event where action = $1",
		[action],
	);
	return rows[0]?.n ?? 0;
}

test("内置处理器在进程内逐条领题、单步结构化作答、直接写结论，不经 MCP 回环也不跑多步智能体", async () => {
	const source = await readFile("src/agents/corpus/solver.ts", "utf8");
	assert.doesNotMatch(source, /@modelcontextprotocol|runAgent/);
	for (const call of [
		"claimDeriveInputs",
		"claimReviewBatch",
		"runStructured",
		"saveDeriveAnswer",
		"submitReviewItem",
	])
		assert.match(source, new RegExp(`\\b${call}\\(`));
});

test("外部领取写读取审计，内置领取不写；两条路径领到同一批，结论进同一张表、先到先得", async () => {
	Object.assign(process.env, {
		DERIVE_MODE: "external",
		DERIVE_TOKEN: "synthetic-queue-derive",
	});
	try {
		for (const kind of ["sync", "derive"] as const)
			assert.equal((await runTask(kind, { trigger: "cli" }))?.failure, null);
		const claim = queue.deriveClaim.parse({ kind: "extract", limit: 3 });
		const before = await auditCount("derive-read");
		const builtin = await queue.claimDeriveInputs("extract", 3);
		assert.equal(await auditCount("derive-read"), before);
		const external = await queue.claimDeriveBatch(claim);
		assert.equal(await auditCount("derive-read"), before + 1);
		assert.equal(external.standard, builtin.standard);
		assert.deepEqual(
			external.inputs,
			builtin.inputs.map(({ id, title, company, description }) => ({
				id,
				title,
				company,
				description,
			})),
		);
		const [first, second] = builtin.inputs;
		assert.ok(first && second);

		const stored = async (key: string) =>
			(
				await pool.query<{ model: string | null; output: unknown }>(
					"select model, output from conclusion where kind = 'extract' and fn_version = $1 and input_key = $2",
					[builtin.standard, key],
				)
			).rows;
		const scheduled: string[] = [];
		const onAccepted = async () => {
			scheduled.push("next");
		};
		const answer = (id: number, items: unknown[] = []) => ({
			kind: "extract" as const,
			standard: builtin.standard,
			results: [{ id, result: { items } }],
		});
		assert.deepEqual(
			await queue.submitDeriveBatch(answer(first.id), { onAccepted }),
			{ results: [{ id: first.id, status: "accepted" }] },
		);
		assert.deepEqual(await stored(first.key), [
			{ model: null, output: { items: [] } },
		]);
		assert.deepEqual(
			await queue.submitDeriveBatch(answer(first.id), { onAccepted }),
			{ results: [{ id: first.id, status: "accepted" }] },
		);
		assert.deepEqual(scheduled, ["next"], "重复交同一答案不再安排下一轮");
		assert.deepEqual(
			await queue.submitDeriveBatch(
				answer(first.id, [{ text: "合成能力", depth: "主导" }]),
				{ onAccepted },
			),
			{ results: [{ id: first.id, status: "conflict" }] },
		);
		assert.deepEqual(
			await queue.submitDeriveBatch(
				{ ...answer(second.id), standard: "extract-v0:old" },
				{ onAccepted },
			),
			{ results: [{ id: second.id, status: "expired" }] },
		);

		await queue.saveDeriveAnswer(
			"extract",
			builtin.standard,
			second.key,
			{ items: [] },
			"fake",
		);
		assert.deepEqual(await stored(second.key), [
			{ model: "fake", output: { items: [] } },
		]);
		assert.deepEqual(
			(await queue.claimDeriveInputs("extract", 3)).inputs
				.map((input) => input.id)
				.filter((id) => id === first.id || id === second.id),
			[],
			"有了结论的输入不再发出去",
		);
	} finally {
		delete process.env.DERIVE_MODE;
		delete process.env.DERIVE_TOKEN;
	}
});

test("词表判定：外部交回和内置处理器走同一道领域规则核对，不合格的不入库", async () => {
	await pool.query("delete from review_word");
	await seed([
		{
			personId: "wq-review-1",
			name: "合成队列人",
			segments: [
				{
					kind: "external",
					months: 12,
					extracted: { skills: ["合成队列甲", "合成队列乙"] },
				},
			],
		},
	]);
	const identity = reviewVersion();
	await collect(pool, identity, [
		{ word: "合成队列甲", people: 1, writers: 1, near: [] },
		{ word: "合成队列乙", people: 1, writers: 1, near: [] },
	]);
	const { words } = await queue.claimReviewBatch(10);
	const byWord = new Map(words.map((w) => [w.word, w.id]));
	const submit = (word: string, judgment: unknown) =>
		queue
			.submitReviewItem({
				id: byWord.get(word),
				guideIdentity: identity,
				judge: "synthetic",
				judgment,
			})
			.then(queue.reviewReceipt);
	assert.deepEqual(
		await submit("合成队列甲", {
			kind: "同一件事",
			target: "合成队列甲",
			why: "无效自指",
		}),
		{ status: "invalid", error: "判定不符合当前词和参考词的指南" },
	);
	assert.deepEqual(await judged(pool, identity), []);
	assert.deepEqual(
		await submit("合成队列甲", { kind: "自成一项", target: "", why: "改正" }),
		{ accepted: true },
	);

	const restore = answerChat(() => ({
		kind: "自成一项",
		target: "",
		why: "合成判定",
	}));
	try {
		await corpusSolver.review(() => {}, {
			after: 0,
			signal: AbortSignal.timeout(60_000),
			limit: 40,
		});
	} finally {
		restore();
	}
	const answers = new Map(
		(await judged(pool, identity)).map((row) => [row.word, row.judge]),
	);
	assert.equal(answers.get("合成队列甲"), "agent:synthetic");
	assert.equal(answers.get("合成队列乙"), `model:${process.env.REVIEW_MODEL}`);
});
