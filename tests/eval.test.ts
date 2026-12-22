import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { answerChat, askedWord, seed, setup } from "./fixture";

const teardown = await setup();
const dir = mkdtempSync(join(tmpdir(), "talent-eval-"));
after(async () => {
	rmSync(dir, { recursive: true });
	await teardown();
});

before(async () => {
	await seed([
		{
			personId: "V001",
			name: "评估样例",
			segments: [{ seqL2: "算法", months: 12 }],
		},
		{
			personId: "V002",
			name: "只被第二个取值找到",
			segments: [{ seqL2: "运算", months: 12 }],
		},
	]);
});

// 必须异步 spawn：子进程会回调当前进程内的假模型服务，spawnSync 会阻塞事件循环导致死锁
function exitCodeOf(script: string, file: string, stdio: "inherit" | "ignore") {
	const child = spawn(process.execPath, [script, file], {
		cwd: process.cwd(),
		env: process.env,
		stdio,
	});
	return new Promise<number | null>((resolve, reject) => {
		child.once("error", reject);
		child.once("close", resolve);
	});
}

function run(expect: string, reject: string[] = []) {
	const file = join(dir, `${expect}-${reject.join("-")}.json`);
	writeFileSync(
		file,
		JSON.stringify([
			{ name: "评估退出码", query: "算法/运算", expect: [expect], reject },
		]),
	);
	return exitCodeOf("scripts/eval.ts", file, "inherit");
}

const subprocess = { timeout: 20_000 };

describe("评估门禁", () => {
	test("全部召回时成功", subprocess, async () => {
		assert.equal(await run("V001"), 0);
	});

	test("漏掉任一已知答案时失败", subprocess, async () => {
		assert.equal(await run("V999"), 1);
	});

	test(
		"放进了已确认不该出现的人也失败：只报召回的话多塞词永远是「变好」",
		subprocess,
		async () => {
			assert.equal(await run("V001", ["V002"]), 1);
			assert.equal(await run("V001", ["V999"]), 0);
		},
	);
});

let corpusCase = 0;
async function runCorpus(
	kind: "extract" | "review",
	cases: unknown[],
	answer: unknown,
) {
	const file = join(dir, `${kind}-${++corpusCase}.json`);
	writeFileSync(file, JSON.stringify(cases));
	const restore = answerChat((_system, prompt) =>
		typeof answer === "function" ? answer(prompt) : answer,
	);
	try {
		return await exitCodeOf(`scripts/eval-${kind}.ts`, file, "ignore");
	} finally {
		restore();
	}
}

describe("语料验收门禁", () => {
	test(
		"无 gold 的抽取用例仍要求合法回答，合法空结果可以通过",
		subprocess,
		async () => {
			const c = {
				name: "形状",
				title: "合成岗位",
				company: "合成公司",
				description: "合成描述状态",
			};
			assert.equal(await runCorpus("extract", [c], { items: "invalid" }), 1);
			assert.equal(await runCorpus("extract", [c], { items: [] }), 0);
		},
	);
	test("抽取的精确率问题也使验收失败", subprocess, async () => {
		const c = {
			name: "精确",
			title: "合成岗位",
			company: "合成公司",
			description: "合成精确描述",
			gold: [{ words: ["数据分析"] }],
		};
		const said = (...texts: string[]) => ({
			items: texts.map((text) => ({ text, depth: "做过" })),
		});
		assert.equal(
			await runCorpus("extract", [c], said("数据分析", "需求分析")),
			1,
		);
		assert.equal(
			await runCorpus(
				"extract",
				[{ ...c, ok: ["需求分析"] }],
				said("数据分析", "需求分析"),
			),
			0,
		);
	});
	test(
		"明确没有能力的原文只接受空抽取，列在答案里的长工具名按全名验收",
		subprocess,
		async () => {
			const c = {
				name: "合成验收",
				title: "工程师",
				company: "某公司",
				description: "本年度目标提高产量",
				gold: [],
			};
			assert.equal(await runCorpus("extract", [c], { items: [] }), 0);
			assert.equal(
				await runCorpus(
					"extract",
					[{ ...c, description: "计划提升下年度产量" }],
					{ items: [{ text: "产量", depth: "提到" }] },
				),
				1,
			);
			const name = "Example Cloud Toolkit";
			assert.equal(
				await runCorpus(
					"extract",
					[{ ...c, description: `熟悉 ${name}。`, gold: [{ words: [name] }] }],
					{ items: [{ text: name, depth: "提到" }] },
				),
				0,
			);
		},
	);
	test(
		"投入档判错也使验收失败，两档都对的写法判成哪一档都通过",
		subprocess,
		async () => {
			// 每次使用不同描述，避免命中同一缓存键跳过后续断言
			const judged = (depth: string) =>
				runCorpus(
					"extract",
					[
						{
							name: "档",
							title: "合成岗位",
							company: "合成公司",
							description: `合成档描述${depth}`,
							gold: [{ words: ["数据分析"], depth: "主导|做过" }],
						},
					],
					{ items: [{ text: "数据分析", depth }] },
				);
			assert.equal(await judged("提到"), 1);
			assert.equal(await judged("做过"), 0);
			assert.equal(await judged("主导"), 0);
		},
	);
	test("只要求了一部分词的用例也检查每个词的作答覆盖", subprocess, async () => {
		const words = ["数据分析", "数据统计", "团队管理"].map((word) => ({
			word,
			people: 3,
		}));
		const c = {
			name: "覆盖",
			words,
			found: [["数据分析", "数据统计"]],
			notFound: [["数据统计", "团队管理"]],
		};
		assert.equal(
			await runCorpus(
				"review",
				[c],
				byWord({
					数据分析: { why: "同义", kind: "同一件事", target: "数据统计" },
					数据统计: { why: "同义", kind: "同一件事", target: "数据分析" },
				}),
			),
			1,
		);
	});
	test("带不带出按生产生效的最终结果验收", subprocess, async () => {
		const words = [
			{ word: "数据分析", people: 10 },
			{ word: "数据统计", people: 3 },
		];
		const c = {
			name: "生效",
			words,
			found: [
				["数据分析", "数据统计"],
				["业务分析", "数据统计"],
			],
		};
		const answer = byWord({
			数据分析: { why: "归属", kind: "属于", target: "业务分析" },
			数据统计: { why: "同义", kind: "同一件事", target: "数据分析" },
		});
		assert.equal(await runCorpus("review", [c], answer), 0);
	});
	test("该判成不是能力的没判成也使验收失败", subprocess, async () => {
		// 改变人数以构造不同缓存键，避免第二次调用复用第一次缓存
		const c = (people: number) => ({
			name: "不是能力",
			words: [
				{ word: "数据分析", people },
				{ word: "策略会", people },
			],
			excluded: ["策略会"],
		});
		const alone = { why: "能力", kind: "自成一项", target: "" };
		assert.equal(
			await runCorpus(
				"review",
				[c(3)],
				byWord({ 数据分析: alone, 策略会: alone }),
			),
			1,
		);
		assert.equal(
			await runCorpus(
				"review",
				[c(4)],
				byWord({
					数据分析: alone,
					策略会: { why: "会议的名字", kind: "不是能力", target: "" },
				}),
			),
			0,
		);
	});
});

function byWord(answers: Record<string, unknown>) {
	return (prompt: string) => {
		return answers[askedWord(prompt)] ?? { why: "", kind: "", target: "" };
	};
}
