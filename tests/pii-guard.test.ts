import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { DomainError } from "#/kernel/errors";
import {
	detectPii,
	type PiiSpan,
	piiDirectory,
	probePiiGuard,
	setPiiDetectorForTests,
	setPiiWorkerForTests,
} from "#/platform/ai/pii-guard";

const source = "🌿联系甲某";
const person: PiiSpan = { start: 4, end: 6, kind: "person" };

test("按批次、顺序和 UTF-16 区间逐条返回；空批次不调用识别器", async () => {
	let calls = 0;
	const restore = setPiiDetectorForTests(async (texts) => {
		calls++;
		assert.deepEqual(texts, ["", source]);
		return [[], [person]];
	});
	try {
		assert.deepEqual(await detectPii([]), []);
		assert.deepEqual(await detectPii(["", source]), [[], [person]]);
		assert.equal(calls, 1);
	} finally {
		restore();
	}
});

test("不完整、标签未知、区间越界、切开代理对或夹带原文均拒绝整批", async () => {
	for (const malformed of [
		[],
		[[person], []],
		[[{ ...person, kind: "unknown" }]],
		[[{ ...person, start: -1 }]],
		[[{ ...person, start: 0.5 }]],
		[[{ ...person, start: 1 }]],
		[[{ ...person, end: source.length + 1 }]],
		[[{ ...person, end: person.start }]],
		[[{ ...person, text: source }]],
	]) {
		const restore = setPiiDetectorForTests(
			async () => malformed as PiiSpan[][],
		);
		try {
			await assert.rejects(detectPii([source]), DomainError);
		} finally {
			restore();
		}
	}
});

test("识别异常统一净化，测试替身退出后恢复上层识别器", async () => {
	const outer = setPiiDetectorForTests(async () => [[person]]);
	try {
		const restore = setPiiDetectorForTests(async () => {
			throw new Error(source);
		});
		try {
			await assert.rejects(detectPii([source]), (error) => {
				assert.ok(error instanceof DomainError);
				assert.ok(!error.message.includes(source));
				assert.equal(error.cause, undefined);
				return true;
			});
		} finally {
			restore();
		}
		assert.deepEqual(await detectPii([source]), [[person]]);
	} finally {
		outer();
	}
});

test("排队时中止不占用识别器，正在识别时中止不采纳迟来的结果", async () => {
	const started = Promise.withResolvers<void>();
	const finish = Promise.withResolvers<PiiSpan[][]>();
	let calls = 0;
	const restore = setPiiDetectorForTests(async () => {
		calls++;
		started.resolve();
		return finish.promise;
	});
	try {
		const first = new AbortController();
		const active = detectPii([source], first.signal);
		await started.promise;
		const second = new AbortController();
		const waiting = detectPii([source], second.signal);
		second.abort();
		await assert.rejects(waiting, { name: "AbortError" });
		first.abort();
		finish.resolve([[person]]);
		await assert.rejects(active, { name: "AbortError" });
		assert.equal(calls, 1);
	} finally {
		finish.resolve([]);
		restore();
	}
});

test("识别环境只接受本地绝对路径", () => {
	assert.equal(
		piiDirectory({ TALENT_PII_DIR: " /synthetic/guard " }),
		"/synthetic/guard",
	);
	assert.throws(() => piiDirectory({ TALENT_PII_DIR: "relative" }), /绝对路径/);
	assert.throws(
		() => piiDirectory({ TALENT_PII_DIR: "https://example.invalid" }),
		/绝对路径/,
	);
});

test("联系方式命中姓名时按私密内容处理，日期保留回访时间，称谓只给同姓线索", async () => {
	const { WorkspacePrivacy } = await import("#/platform/ai/workspace-privacy");
	const { shortSurname } = await import("#/kernel/pii-mention");
	const restore = setPiiDetectorForTests(async (texts) =>
		texts.map((text) =>
			[...text.matchAll(/张|周五|2001-01-01|sample/g)].map((m) => ({
				start: m.index,
				end: m.index + m[0].length,
				kind: ["张", "sample"].includes(m[0]) ? "person" : "date",
			})),
		),
	);
	try {
		const found: string[] = [];
		const [masked] = await new WorkspacePrivacy().mask(
			[
				"张总，生日2001-01-01，周五回访，工号：Ａ１２３，sample@example.invalid，１３８００００００００",
			],
			(raw, person) => {
				if (!person) return "隐";
				found.push(raw);
				return "人";
			},
		);
		assert.deepEqual(found, ["张总"]);
		assert.equal(masked, "人,生日隐,周五回访,隐,隐,隐");
		assert.equal(shortSurname("张总"), "张");
		assert.equal(shortSurname("小李"), "李");
		assert.equal(shortSurname("周五"), undefined);
	} finally {
		restore();
	}
});

test("称谓匹配不切开完整业务词，仍能保护日常口语中的简称", async () => {
	const { replacePii } = await import("#/kernel/pii-mention");
	const jobs = "微信小程序、基金经理、工程总监、流程经理、资金经理、施工";
	assert.equal(
		replacePii(jobs, [], undefined, () => "***"),
		jobs,
	);
	assert.equal(
		replacePii("请联系张总、王姐和小李", [], undefined, () => "***"),
		"请联系***、***和***",
	);
});

test("replay 保护 tool-result.output 协议外壳并继续脱敏内部 PII", async () => {
	const { PrivacyUnavailable, WorkspacePrivacy } = await import(
		"#/platform/ai/workspace-privacy"
	);
	const restore = setPiiDetectorForTests(async (texts) =>
		texts.map((text) =>
			[...text.matchAll(/json|text|type|value|张三/g)].map((m) => ({
				start: m.index,
				end: m.index + m[0].length,
				kind: "person",
			})),
		),
	);
	const privacy = new WorkspacePrivacy();
	const redact = (s: string) =>
		s.replaceAll("json", "***").replaceAll("text", "***");
	try {
		const replayed = await privacy.replay(
			[
				{
					role: "tool",
					content: [
						{
							type: "tool-result",
							toolCallId: "c1",
							toolName: "lookup",
							output: {
								type: "json",
								value: { note: "张三用了 json", nested: "value" },
							},
						},
						{
							type: "tool-result",
							toolCallId: "c2",
							toolName: "lookup",
							output: { type: "text", value: "张三 text" },
						},
						{
							type: "tool-result",
							toolCallId: "c3",
							toolName: "lookup",
							output: { type: "error-text", value: "张三失败" },
						},
						{
							type: "tool-result",
							toolCallId: "c4",
							toolName: "lookup",
							output: { type: "error-json", value: { reason: "type" } },
						},
						{
							type: "tool-result",
							toolCallId: "c5",
							toolName: "lookup",
							output: {
								type: "content",
								value: [{ type: "text", text: "张三 json" }],
							},
						},
					],
				},
			],
			redact,
		);
		const parts = replayed[0]?.content as Array<{
			type: "tool-result";
			output: unknown;
		}>;
		assert.deepEqual(parts[0]?.output, {
			type: "json",
			value: { note: "***用了 ***", nested: "***" },
		});
		assert.deepEqual(parts[1]?.output, { type: "text", value: "*** ***" });
		assert.deepEqual(parts[2]?.output, {
			type: "error-text",
			value: "***失败",
		});
		assert.deepEqual(parts[3]?.output, {
			type: "error-json",
			value: { reason: "***" },
		});
		assert.deepEqual(parts[4]?.output, {
			type: "content",
			value: [{ type: "text", text: "*** ***" }],
		});

		await assert.rejects(
			privacy.replay([
				{
					role: "tool",
					content: [
						{
							type: "tool-result",
							toolCallId: "c6",
							toolName: "lookup",
							output: { type: "execution-denied", reason: "no" },
						},
					],
				},
			]),
			PrivacyUnavailable,
		);

		const forged = Object.assign(Object.create({ type: "text" }), {
			value: "hello",
		});
		const forgedContent = Object.assign(Object.create({ type: "text" }), {
			text: "hello",
		});
		for (const bad of [
			{
				type: "text",
				value: "ok",
				providerOptions: { vendor: { leak: "张三" } },
			},
			{ type: "json", value: {}, extra: "张三" },
			{
				type: "content",
				value: [
					{ type: "text", text: "ok", providerOptions: { leak: "张三" } },
				],
			},
			{
				type: "content",
				value: [{ type: "text", text: "ok", extra: "张三" }],
			},
			forged,
			{ type: "content", value: [forgedContent] },
		]) {
			await assert.rejects(
				privacy.replay([
					{
						role: "tool",
						content: [
							{
								type: "tool-result",
								toolCallId: "c7",
								toolName: "lookup",
								output: bad as never,
							},
						],
					},
				]),
				PrivacyUnavailable,
			);
		}
	} finally {
		restore();
	}
});

/** 轮询判断某子进程是否已退出。 */
async function waitExited(pid: number, maxMs = 3000): Promise<void> {
	const deadline = Date.now() + maxMs;
	for (;;) {
		try {
			process.kill(pid, 0);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ESRCH") return;
		}
		assert.ok(Date.now() < deadline, `子进程 ${pid} 未在规定时间内退出`);
		await sleep(15);
	}
}

describe("真实子进程协议桥", () => {
	async function withTempDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
		const dir = await mkdtemp(join(tmpdir(), "pii-bridge-"));
		try {
			return await fn(dir);
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	}

	async function writeFakeWorker(dir: string, script: string): Promise<string> {
		const path = join(dir, "worker.mjs");
		await writeFile(path, script, "utf8");
		return path;
	}

	test("正常握手 ready、批次识别返回与长驻进程复用", async () => {
		await withTempDir(async (dir) => {
			const pidLog = join(dir, "pids.log");
			const script = await writeFakeWorker(
				dir,
				`import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";
appendFileSync(${JSON.stringify(pidLog)}, process.pid + "\\n");
const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
	const texts = JSON.parse(line);
	const out = texts.map((text) => {
		const idx = text.indexOf("甲某");
		return idx >= 0 ? [{ kind: "person", start: idx, end: idx + 2 }] : [];
	});
	process.stdout.write(JSON.stringify(out) + "\\n");
});
`,
			);
			const restore = setPiiWorkerForTests({
				command: process.execPath,
				args: [script],
			});
			try {
				assert.equal(await probePiiGuard(), true);
				assert.deepEqual(await detectPii(["", source]), [[], [person]]);
				assert.deepEqual(await detectPii([source]), [[person]]);
				const pids = (await readFile(pidLog, "utf8")).trim().split("\n");
				// probePiiGuard 起一次独立探测进程；两次 detectPii 复用同一个长驻进程。
				assert.equal(pids.length, 2);
				assert.notEqual(pids[0], pids[1]);
			} finally {
				restore();
			}
		});
	});

	test("进程启动失败与退出码 2/3 均拒绝并净化异常", async () => {
		await withTempDir(async (dir) => {
			// 未配置测试替身时，不存在的安装目录应令 probePiiGuard 返回 false。
			assert.equal(
				await probePiiGuard({ TALENT_PII_DIR: join(dir, "missing-pii-dir") }),
				false,
			);

			// 无法启动的命令
			const restoreMissing = setPiiWorkerForTests({
				command: join(dir, "nonexistent-binary"),
			});
			try {
				assert.equal(await probePiiGuard(), false);
				await assert.rejects(detectPii([source]), (error) => {
					assert.ok(error instanceof DomainError);
					assert.ok(!error.message.includes(source));
					assert.equal(error.cause, undefined);
					return true;
				});
			} finally {
				restoreMissing();
			}

			// 退出码 2（加载失败）与退出码 3（识别失败）
			for (const code of [2, 3]) {
				const script = await writeFakeWorker(dir, `process.exit(${code});\n`);
				const restore = setPiiWorkerForTests({
					command: process.execPath,
					args: [script],
				});
				try {
					assert.equal(await probePiiGuard(), false);
					await assert.rejects(detectPii([source]), (error) => {
						assert.ok(error instanceof DomainError);
						assert.ok(!error.message.includes(source));
						assert.equal(error.cause, undefined);
						return true;
					});
				} finally {
					restore();
				}
			}
		});
	});

	test("坏 JSON 响应立即熔断并杀进程，下次请求重新拉起恢复", async () => {
		await withTempDir(async (dir) => {
			const pidLog = join(dir, "pids.log");
			const stateFile = join(dir, "runs.txt");
			const script = await writeFakeWorker(
				dir,
				`import { appendFileSync, existsSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
appendFileSync(${JSON.stringify(pidLog)}, process.pid + "\\n");
const firstRun = !existsSync(${JSON.stringify(stateFile)});
if (firstRun) writeFileSync(${JSON.stringify(stateFile)}, "1");
const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
	if (firstRun) {
		process.stdout.write("{broken-json\\n");
		return;
	}
	const texts = JSON.parse(line);
	process.stdout.write(JSON.stringify(texts.map(() => [${JSON.stringify(person)}])) + "\\n");
});
`,
			);
			const restore = setPiiWorkerForTests({
				command: process.execPath,
				args: [script],
			});
			try {
				await assert.rejects(detectPii([source]), DomainError);
				const firstPid = Number(
					(await readFile(pidLog, "utf8")).trim().split("\n")[0],
				);
				await waitExited(firstPid);
				assert.deepEqual(await detectPii([source]), [[person]]);
				const pids = (await readFile(pidLog, "utf8")).trim().split("\n");
				assert.equal(pids.length, 2);
				assert.notEqual(pids[0], pids[1]);
			} finally {
				restore();
			}
		});
	});

	test("无 pending 时收到意外 stdout 行主动熔断杀进程", async () => {
		await withTempDir(async (dir) => {
			const pidLog = join(dir, "pids.log");
			const script = await writeFakeWorker(
				dir,
				`import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";
appendFileSync(${JSON.stringify(pidLog)}, process.pid + "\\n");
const rl = createInterface({ input: process.stdin });
rl.on("line", () => {
	process.stdout.write(JSON.stringify([[${JSON.stringify(person)}]]) + "\\n");
	setTimeout(() => {
		process.stdout.write("[]\\n");
	}, 20);
});
`,
			);
			const restore = setPiiWorkerForTests({
				command: process.execPath,
				args: [script],
			});
			try {
				assert.deepEqual(await detectPii([source]), [[person]]);
				const firstPid = Number(
					(await readFile(pidLog, "utf8")).trim().split("\n")[0],
				);
				// 意外 stdout 行触发主动熔断并杀进程
				await waitExited(firstPid);
				// 后续请求自动重新拉起新进程
				assert.deepEqual(await detectPii([source]), [[person]]);
				const pids = (await readFile(pidLog, "utf8")).trim().split("\n");
				assert.equal(pids.length, 2);
				assert.notEqual(pids[0], pids[1]);
			} finally {
				restore();
			}
		});
	});

	test("单次请求超时杀进程后，下次请求自动重新拉起恢复", async () => {
		await withTempDir(async (dir) => {
			const pidLog = join(dir, "pids.log");
			const stateFile = join(dir, "stalled.txt");
			const script = await writeFakeWorker(
				dir,
				`import { appendFileSync, existsSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
appendFileSync(${JSON.stringify(pidLog)}, process.pid + "\\n");
const shouldStall = !existsSync(${JSON.stringify(stateFile)});
if (shouldStall) writeFileSync(${JSON.stringify(stateFile)}, "1");
const rl = createInterface({ input: process.stdin });
rl.on("line", () => {
	if (shouldStall) return;
	process.stdout.write(JSON.stringify([[${JSON.stringify(person)}]]) + "\\n");
});
`,
			);
			const restore = setPiiWorkerForTests({
				command: process.execPath,
				args: [script],
				timeoutMs: 150,
			});
			try {
				await assert.rejects(detectPii([source]), DomainError);
				const firstPid = Number(
					(await readFile(pidLog, "utf8")).trim().split("\n")[0],
				);
				await waitExited(firstPid);
				assert.deepEqual(await detectPii([source]), [[person]]);
				const pids = (await readFile(pidLog, "utf8")).trim().split("\n");
				assert.equal(pids.length, 2);
				assert.notEqual(pids[0], pids[1]);
			} finally {
				restore();
			}
		});
	});
});
