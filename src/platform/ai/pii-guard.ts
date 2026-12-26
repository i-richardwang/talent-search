import "@tanstack/react-start/server-only";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { gate, limited } from "#/kernel/concurrent";
import { DomainError } from "#/kernel/errors";

const span = z.strictObject({
	kind: z.enum([
		"person",
		"phone",
		"email",
		"address",
		"account",
		"secret",
		"date",
		"url",
	]),
	start: z.int().nonnegative(),
	end: z.int().positive(),
});
export type PiiSpan = z.infer<typeof span>;
const batch = z.array(z.array(span));
const TIMEOUT_MS = 60_000;
const unavailable = () =>
	new DomainError("本地个人信息保护暂不可用，本次内容未发送给模型");

export function piiDirectory(env: NodeJS.ProcessEnv = process.env) {
	const path =
		env.TALENT_PII_DIR?.trim() ||
		join(homedir(), ".cache", "talent-search", "pii");
	if (!isAbsolute(path)) throw new Error("TALENT_PII_DIR 需要绝对路径");
	return path;
}

function workerPath() {
	let dir = dirname(fileURLToPath(import.meta.url));
	for (let up = 0; up <= 5; up++, dir = dirname(dir)) {
		const path = join(dir, "scripts", "pii", "worker.py");
		if (existsSync(path)) return path;
	}
	throw unavailable();
}

function startWorker(env: NodeJS.ProcessEnv) {
	const override = process.env.NODE_ENV === "test" ? testWorker : undefined;
	const timeoutMs = override?.timeoutMs ?? TIMEOUT_MS;
	const child = override
		? spawn(override.command, [...(override.args ?? [])], {
				stdio: ["pipe", "pipe", "ignore"],
				env: override.env ?? { PATH: process.env.PATH ?? "" },
			})
		: (() => {
				const root = piiDirectory(env);
				return spawn(
					join(root, "venv/bin/python"),
					["-I", "-B", workerPath(), root],
					{
						stdio: ["pipe", "pipe", "ignore"],
						env: {
							ORT_DISABLE_TELEMETRY: "1",
							HF_HUB_OFFLINE: "1",
							TOKENIZERS_PARALLELISM: "false",
						},
					},
				);
			})();
	const lines = createInterface({ input: child.stdout });
	// 空闲进程不应拖住命令行退出。Bun 的子进程管道额外持有事件循环引用。
	if ("unref" in child.stdout && typeof child.stdout.unref === "function")
		child.stdout.unref();
	let pending: PromiseWithResolvers<string> | undefined;
	let idle: ReturnType<typeof setTimeout> | undefined;
	let closed = false;
	function close() {
		if (closed) return;
		closed = true;
		clearTimeout(idle);
		pending?.reject(unavailable());
		pending = undefined;
		child.kill();
	}
	child.on("error", () => {
		console.error("本地个人信息识别进程无法启动，请检查安装目录");
		close();
	});
	child.on("exit", (code) => {
		if (!code) return;
		console.error("本地个人信息识别进程退出", {
			reason:
				code === 2 ? "加载失败" : code === 3 ? "识别失败" : "运行环境异常",
		});
	});
	child.stdin.on("error", close);
	child.stdout.on("error", close);
	lines.on("error", close);
	lines.on("close", close);
	lines.on("line", (line) => {
		if (!pending) return close();
		pending.resolve(line);
		pending = undefined;
	});
	return {
		close,
		get closed() {
			return closed;
		},
		async ask(texts: readonly string[], signal: AbortSignal) {
			signal.throwIfAborted();
			if (closed || pending) throw unavailable();
			clearTimeout(idle);
			child.ref();
			signal.addEventListener("abort", close, { once: true });
			try {
				const reply = Promise.withResolvers<string>();
				pending = reply;
				child.stdin.write(`${JSON.stringify(texts)}\n`);
				const result: unknown = JSON.parse(await reply.promise);
				idle = setTimeout(close, timeoutMs).unref();
				child.unref();
				return result;
			} finally {
				signal.removeEventListener("abort", close);
			}
		},
	};
}

// 加载和校验权重，不传入任何业务文本。
export async function probePiiGuard(
	env: NodeJS.ProcessEnv = process.env,
): Promise<boolean> {
	let probe: ReturnType<typeof startWorker> | undefined;
	const timeoutMs =
		process.env.NODE_ENV === "test" && testWorker?.timeoutMs
			? Math.min(testWorker.timeoutMs, 15_000)
			: 15_000;
	try {
		probe = startWorker(env);
		const answer = await probe.ask([], AbortSignal.timeout(timeoutMs));
		return Array.isArray(answer) && answer.length === 0;
	} catch {
		return false;
	} finally {
		probe?.close();
	}
}

export type PiiWorkerCommand = {
	command: string;
	args?: readonly string[];
	env?: NodeJS.ProcessEnv;
	timeoutMs?: number;
};
let testWorker: PiiWorkerCommand | undefined;
export function setPiiWorkerForTests(config: PiiWorkerCommand): () => void {
	if (process.env.NODE_ENV !== "test") throw unavailable();
	const previous = testWorker;
	worker?.close();
	worker = undefined;
	testWorker = config;
	return () => {
		worker?.close();
		worker = undefined;
		testWorker = previous;
	};
}

let fake: typeof detectPii | undefined;
export function setPiiDetectorForTests(fn: typeof detectPii): () => void {
	if (process.env.NODE_ENV !== "test") throw unavailable();
	const previous = fake;
	fake = fn;
	return () => {
		fake = previous;
	};
}

// 一次只投递一批；中止或协议错误立即丢弃进程，后续请求不会接到上一批的结果。
const serial = gate(1);
let worker: ReturnType<typeof startWorker> | undefined;

export async function detectPii(
	texts: readonly string[],
	signal?: AbortSignal,
): Promise<PiiSpan[][]> {
	signal?.throwIfAborted();
	if (!texts.length) return [];
	const timeoutMs =
		process.env.NODE_ENV === "test" && testWorker?.timeoutMs
			? testWorker.timeoutMs
			: TIMEOUT_MS;
	const deadline = signal
		? limited(signal, timeoutMs)
		: AbortSignal.timeout(timeoutMs);
	const detector = fake;
	return serial(async () => {
		try {
			if (!detector && process.env.NODE_ENV === "test" && !testWorker)
				throw unavailable();
			if (!detector && (!worker || worker.closed))
				worker = startWorker(process.env);
			const raw = detector
				? await detector(texts, deadline)
				: await worker?.ask(texts, deadline);
			deadline.throwIfAborted();
			const results = batch.parse(raw);
			if (results.length !== texts.length) throw unavailable();
			for (const [index, spans] of results.entries()) {
				const text = texts[index];
				if (text === undefined) throw unavailable();
				for (const { start, end } of spans) {
					if (
						start >= end ||
						end > text.length ||
						!text.slice(start, end).isWellFormed()
					)
						throw unavailable();
				}
			}
			return results;
		} catch {
			if (!detector) worker?.close();
			signal?.throwIfAborted();
			throw unavailable();
		}
	}, deadline);
}
