import assert from "node:assert/strict";
import { after, test } from "node:test";
import { blindRedactor } from "#/kernel/redaction";
import { answerChat, setup } from "./fixture";

const teardown = await setup();
after(teardown);
const { assessPersonCondition, chunksOf, excerpt } = await import(
	"#/agents/search/assess"
);
const text = "岗位：系统工程师\n简历原文：独立负责\n  平台建设，跟进发布。";
const input = { label: "平台", criterion: "负责平台建设" };
let serial = 0;
/** 每段给一个不重复的内容键，互不共用在途结论。 */
const fresh = (texts: readonly string[]) =>
	texts.map((text) => ({ content: `synthetic-${serial++}`, text }));
const assess = (
	texts: readonly string[],
	over: Partial<Parameters<typeof assessPersonCondition>[0]> = {},
	signal?: AbortSignal,
) =>
	assessPersonCondition(
		{ version: "synthetic", ...input, segments: fresh(texts), ...over },
		signal,
	);
type Asked = { segments: { n: number; text: string }[] };
test("只接受原文中的连续摘录，忽略换行与多空格", () => {
	assert.equal(excerpt(text, "独立负责   平台建设"), "独立负责 平台建设");
	for (const bad of ["系统工程师", "虚构", "建设发布", ""])
		assert.equal(excerpt(text, bad), null);
	assert.equal(excerpt("无原文", "无原文"), null);
	assert.equal(
		excerpt(`简历原文：${"甲".repeat(121)}`, "甲".repeat(121)),
		null,
	);
	assert.equal(
		excerpt("简历原文：example@demo.invalid", "example@demo.invalid"),
		null,
	);
});
test("容忍额外字段，按编号恢复三态，剥离身份、联系方式、内部词和编造内容", async () => {
	let prompt = "";
	const restore = answerChat((_, body) => {
		prompt = body;
		return {
			extra: true,
			items: [
				{
					n: 3,
					verdict: "unfit",
					score: 1,
					quote: "跟进发布",
					reason: "仅跟进发布",
				},
				{
					n: 1,
					verdict: "fit",
					score: 99,
					quote: "平台建设",
					reason: "模型判定",
					extra: 1,
				},
				{
					n: 2,
					verdict: "borderline",
					score: 32,
					quote: "并未出现",
					reason: "联系 a@demo.invalid",
				},
				{ n: 4, verdict: "fit", score: 88, reason: "合成某甲" },
			],
		};
	});
	try {
		const out = await assess(
			[text, text, text, `${text}合成某甲 YQ567 13800000000 a@demo.invalid`],
			{
				redact: blindRedactor({
					names: ["合成某甲"],
					empId: "YQ567",
					personId: "synthetic-person",
				}),
			},
		);
		assert.doesNotMatch(prompt, /合成某甲|YQ567|13800000000|demo.invalid/);
		assert.deepEqual(out, [
			{ verdict: "fit", score: 99, quote: "平台建设", reason: null },
			{ verdict: "borderline", score: 32, quote: null, reason: null },
			{ verdict: "unfit", score: null, quote: null, reason: "仅跟进发布" },
			{ verdict: "fit", score: 88, quote: null, reason: null },
		]);
	} finally {
		restore();
	}
});
test("漏号后定向修正，拒绝重复编号、越界编号和无效分数", async () => {
	const item = { n: 1, verdict: "borderline", score: 1 };
	let calls = 0;
	const restore = answerChat(() => ({ items: ++calls === 1 ? [] : [item] }));
	try {
		assert.equal((await assess([text]))[0]?.score, 1);
		assert.equal(calls, 2);
	} finally {
		restore();
	}
	for (const items of [
		[item, item],
		[{ ...item, n: 2 }],
		...[0, 101, 1.1, undefined].map((score) => [{ ...item, score }]),
	]) {
		calls = 0;
		const restore = answerChat(() => {
			calls++;
			return { items };
		});
		try {
			await assert.rejects(assess([text]));
			assert.equal(calls, 2);
		} finally {
			restore();
		}
	}
});

test("不截断长原文，丢弃过长理由", async () => {
	const end = "负责最终验收";
	const restore = answerChat(() => ({
		items: [
			{ n: 1, verdict: "fit", score: 88, quote: end, reason: "甲".repeat(81) },
		],
	}));
	try {
		const [result] = await assess([text + "材料".repeat(8000) + end]);
		assert.equal(result?.quote, end);
		assert.equal(result?.reason, null);
	} finally {
		restore();
	}
});

test("简历摘录与业务理由允许模型和工具，仍剥离系统处理细节", async () => {
	const quote = "主导大语言模型训练和研发工具链建设";
	const reason = "负责模型输出评估和工具链交付";
	const restore = answerChat(() => ({
		items: [
			{ n: 1, verdict: "fit", score: 92, quote, reason },
			{
				n: 2,
				verdict: "borderline",
				score: 55,
				quote,
				reason: "查询理解后命中条件表",
			},
		],
	}));
	try {
		const out = await assess(Array(2).fill(`简历原文：${quote}`));
		assert.equal(out[0]?.quote, quote);
		assert.equal(out[0]?.reason, reason);
		assert.equal(out[1]?.reason, null);
	} finally {
		restore();
	}
});

test("超过六段或十二千字节就按原顺序分块，单段再长也独占一块、不截断", () => {
	const sized = (bytes: number) => ({ text: "a".repeat(bytes) });
	assert.deepEqual(
		chunksOf(Array.from({ length: 15 }, () => sized(10))).map((c) => c.length),
		[6, 6, 3],
	);
	const mixed = [4096, 4096, 4096, 4096, 20_000, 10, 10].map(sized);
	const chunks = chunksOf(mixed);
	assert.deepEqual(
		chunks.map((c) => c.length),
		[3, 1, 1, 2],
	);
	assert.deepEqual(chunks.flat(), mixed, "顺序不变，一段不丢");
	assert.equal(chunks[2]?.[0]?.text.length, 20_000);
	assert.deepEqual(chunksOf([]), []);
});

test("十五段的长简历分三次并发核验，各块独立编号，按原顺序合并", async () => {
	const sizes: number[] = [];
	const restore = answerChat((_, prompt) => {
		const { segments } = JSON.parse(prompt) as Asked;
		sizes.push(segments.length);
		assert.deepEqual(
			segments.map((s) => s.n),
			segments.map((_, i) => i + 1),
		);
		return {
			items: segments
				.map(({ n, text }) => ({
					n,
					verdict: "fit",
					score: Number(text.slice(text.indexOf("第") + 1)),
				}))
				.reverse(),
		};
	});
	try {
		const out = await assess(
			Array.from({ length: 15 }, (_, i) => `第${i + 1}`),
		);
		assert.deepEqual(
			out.map((r) => r.score),
			Array.from({ length: 15 }, (_, i) => i + 1),
		);
		assert.deepEqual(sizes.sort(), [3, 6, 6]);
	} finally {
		restore();
	}
});

test("同一版本、判据与内容的段并发只调一次；一方取消不打断另一方，全部取消后重新发起", async () => {
	const segments = fresh([text, `${text}补充`]);
	const ask = (signal?: AbortSignal) =>
		assessPersonCondition({ version: "shared", ...input, segments }, signal);
	const answer = {
		items: [
			{ n: 1, verdict: "fit", score: 90, quote: "平台建设" },
			{ n: 2, verdict: "unfit" },
		],
	};
	let calls = 0;
	let hold = Promise.withResolvers<void>();
	let entered = Promise.withResolvers<void>();
	const restore = answerChat(async () => {
		calls++;
		entered.resolve();
		await hold.promise;
		return answer;
	});
	try {
		const leaving = new AbortController();
		const staying = new AbortController();
		const left = ask(leaving.signal);
		const stayed = ask(staying.signal);
		const overlapping = assessPersonCondition({
			version: "shared",
			...input,
			segments: segments.slice(1),
		});
		await entered.promise;
		leaving.abort(new Error("关掉了页签"));
		await assert.rejects(left, /关掉了页签/);
		hold.resolve();
		assert.deepEqual(
			(await stayed).map((r) => r.verdict),
			["fit", "unfit"],
		);
		assert.deepEqual(
			(await overlapping).map((r) => r.verdict),
			["unfit"],
			"只要其中一段的请求共用同一次调用",
		);
		assert.equal(calls, 1);
		assert.equal(
			(
				await assessPersonCondition({
					version: "other-version",
					...input,
					segments,
				})
			).length,
			2,
		);
		assert.equal(calls, 2, "换了版本不共用");

		calls = 0;
		hold = Promise.withResolvers<void>();
		entered = Promise.withResolvers<void>();
		const a = new AbortController();
		const b = new AbortController();
		const both = [ask(a.signal), ask(b.signal)];
		await entered.promise;
		a.abort(new Error("甲取消"));
		b.abort(new Error("乙取消"));
		await assert.rejects(both[0] ?? Promise.resolve(), /甲取消/);
		await assert.rejects(both[1] ?? Promise.resolve(), /乙取消/);
		hold.resolve();
		assert.equal((await ask()).length, 2);
		assert.equal(calls, 2, "被全部取消的那次不留给后来者");
	} finally {
		hold.resolve();
		restore();
	}
});

test("失败不留存：同一段下一次重新核验", async () => {
	const segments = fresh([text]);
	const ask = () =>
		assessPersonCondition({ version: "retry", ...input, segments });
	let calls = 0;
	const restore = answerChat(() => ({
		items: ++calls <= 2 ? [] : [{ n: 1, verdict: "unfit" }],
	}));
	try {
		await assert.rejects(ask());
		assert.equal((await ask())[0]?.verdict, "unfit");
		assert.equal(calls, 3);
	} finally {
		restore();
	}
});
