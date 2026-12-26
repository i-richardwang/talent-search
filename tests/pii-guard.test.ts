import assert from "node:assert/strict";
import { test } from "node:test";
import { DomainError } from "#/kernel/errors";
import {
	detectPii,
	type PiiSpan,
	piiDirectory,
	setPiiDetectorForTests,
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
