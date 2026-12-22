import assert from "node:assert/strict";
import { after, test } from "node:test";
import { gate } from "#/kernel/concurrent";
import { blindRedactor } from "#/kernel/redaction";
import { answerChat, setup } from "./fixture";

const teardown = await setup();
after(teardown);
const { assessSegments, chunksOf, excerpt } = await import(
	"#/agents/search/assess"
);
type Segment = Parameters<typeof assessSegments>[0]["segments"][number];
type Watch = Parameters<typeof assessSegments>[1];

const text = "岗位：系统工程师\n简历原文：独立负责\n  平台建设，跟进发布。";
const input = { label: "平台", criterion: "负责平台建设" };
let serial = 0;
/** 每段给一个不重复的内容键，互不共用在途结论；是否带原文按文本自己的标记算。 */
const segment = (text: string, over: Partial<Segment> = {}): Segment => ({
	personId: "一人",
	content: `synthetic-${serial++}`,
	text,
	hasDescription: text.includes("简历原文："),
	...over,
});
const assess = (
	segments: readonly Segment[],
	watch?: Watch,
	over: Partial<Parameters<typeof assessSegments>[0]> = {},
) =>
	assessSegments({ version: "synthetic", ...input, segments, ...over }, watch);

type Prompted = {
	label: string;
	criterion: string;
	segments: { n: number; text: string }[];
};
/** 记下每次请求，按文本逐段作答；答 null 的段整次请求都不成。 */
function answering(answer: (text: string) => object | null) {
	const asked: Prompted[] = [];
	const restore = answerChat((_, prompt) => {
		const request = JSON.parse(prompt) as Prompted;
		asked.push(request);
		const items = request.segments.map(({ n, text }) => {
			const item = answer(text);
			return item && { n, ...item };
		});
		return { items: items.includes(null) ? [] : items };
	});
	return {
		asked,
		restore,
		texts: () => asked.map((r) => r.segments.map((s) => s.text)),
	};
}
const yes = { verdict: "fit", score: 90, reason: "本人负责" };

test("只接受原文中的连续摘录，忽略换行与多空格，超过六十字不收", () => {
	assert.equal(excerpt(text, "独立负责   平台建设"), "独立负责 平台建设");
	for (const bad of ["系统工程师", "虚构", "建设发布", ""])
		assert.equal(excerpt(text, bad), null);
	assert.equal(excerpt("无原文", "无原文"), null);
	const long = `简历原文：${"甲".repeat(61)}`;
	assert.equal(excerpt(long, "甲".repeat(61)), null);
	assert.equal(excerpt(long, "甲".repeat(60)), "甲".repeat(60));
	assert.equal(
		excerpt("简历原文：example@demo.invalid", "example@demo.invalid"),
		null,
	);
});

test("容忍额外字段，按编号恢复三态，剥离身份、联系方式、内部词和编造内容，分数归到 5 分档", async () => {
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
	const redact = blindRedactor({
		names: ["合成某甲"],
		empId: "YQ567",
		personId: "synthetic-person",
	});
	try {
		const out = await assess(
			[
				text,
				text,
				text,
				`${text}合成某甲 YQ567 13800000000 a@demo.invalid`,
			].map((t) => segment(t, { redact })),
		);
		assert.doesNotMatch(prompt, /合成某甲|YQ567|13800000000|demo.invalid/);
		assert.deepEqual(out, [
			{ verdict: "fit", score: 100, quote: "平台建设", reason: null },
			{ verdict: "borderline", score: 30, quote: null, reason: null },
			{ verdict: "unfit", score: null, quote: null, reason: "仅跟进发布" },
			{ verdict: "fit", score: 90, quote: null, reason: null },
		]);
	} finally {
		restore();
	}
});

test("漏号、重复与越界编号、段外分数都退回重答，两次不成则没有结论", async () => {
	const item = { n: 1, verdict: "borderline", score: 1 };
	let calls = 0;
	const restore = answerChat(() => ({ items: ++calls === 1 ? [] : [item] }));
	try {
		assert.equal((await assess([segment(text)]))[0]?.score, 5);
		assert.equal(calls, 2);
	} finally {
		restore();
	}
	const outOfBand = [
		...[0, 75, 100, 1.1, undefined].map((score) => ({ ...item, score })),
		...[0, 74, 101, undefined].map((score) => ({
			...item,
			verdict: "fit",
			score,
		})),
	];
	for (const items of [
		[item, item],
		[{ ...item, n: 2 }],
		...outOfBand.map((bad) => [bad]),
	]) {
		calls = 0;
		const restore = answerChat(() => {
			calls++;
			return { items };
		});
		try {
			assert.deepEqual(await assess([segment(text)]), [null]);
			assert.equal(calls, 2);
		} finally {
			restore();
		}
	}
});

test("不截断长原文；理由写长了截到三十字，不丢掉", async () => {
	const end = "负责最终验收";
	const restore = answerChat(() => ({
		items: [
			{ n: 1, verdict: "fit", score: 85, quote: end, reason: "甲".repeat(81) },
		],
	}));
	try {
		const [result] = await assess([segment(text + "材料".repeat(8000) + end)]);
		assert.equal(result?.quote, end);
		assert.equal(result?.reason, `${"甲".repeat(29)}…`);
	} finally {
		restore();
	}
});

test("简历摘录与业务理由允许模型和工具，仍剥离系统处理细节", async () => {
	const quote = "主导大语言模型训练和研发工具链建设";
	const reason = "负责模型输出评估和工具链交付";
	const restore = answerChat(() => ({
		items: [
			{ n: 1, verdict: "fit", score: 90, quote, reason },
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
		const out = await assess(
			Array.from({ length: 2 }, () => segment(`简历原文：${quote}`)),
		);
		assert.equal(out[0]?.quote, quote);
		assert.equal(out[0]?.reason, reason);
		assert.equal(out[1]?.reason, null);
	} finally {
		restore();
	}
});

test("超过段数或十二千字节就按原顺序分块，单段再长也独占一块、不截断", () => {
	const sized = (bytes: number) => ({ text: "a".repeat(bytes) });
	const many = Array.from({ length: 15 }, () => sized(10));
	assert.deepEqual(
		chunksOf(many, 6).map((c) => c.length),
		[6, 6, 3],
	);
	assert.deepEqual(
		chunksOf(many, 12).map((c) => c.length),
		[12, 3],
	);
	const mixed = [4096, 4096, 4096, 4096, 20_000, 10, 10].map(sized);
	const chunks = chunksOf(mixed, 6);
	assert.deepEqual(
		chunks.map((c) => c.length),
		[3, 1, 1, 2],
	);
	assert.deepEqual(chunks.flat(), mixed, "顺序不变，一段不丢");
	assert.equal(chunks[2]?.[0]?.text.length, 20_000);
	assert.deepEqual(chunksOf([], 6), []);
});

test("十五段的长简历分三次核验，各块独立编号，按原顺序合并", async () => {
	const { asked, restore } = answering((text) => ({
		...yes,
		score: 75 + (Number(text.slice(text.indexOf("第") + 1)) % 6) * 5,
	}));
	try {
		const out = await assess(
			Array.from({ length: 15 }, (_, i) => segment(`简历原文：第${i}`)),
		);
		assert.deepEqual(
			out.map((r) => r?.score),
			Array.from({ length: 15 }, (_, i) => 75 + (i % 6) * 5),
		);
		assert.deepEqual(
			asked.map((r) => r.segments.length).sort((a, b) => a - b),
			[3, 6, 6],
		);
		for (const { segments } of asked)
			assert.deepEqual(
				segments.map((s) => s.n),
				segments.map((_, i) => i + 1),
			);
	} finally {
		restore();
	}
});

test("只有结构化信息的段跨人合批，每次至多十二段；带原文的段一次只读一个人", async () => {
	const { texts, restore } = answering(() => yes);
	try {
		const structured = Array.from({ length: 14 }, (_, i) =>
			segment(`岗位：甲${i}`, { personId: `人${i}` }),
		);
		const described = ["乙", "丙"].flatMap((personId) =>
			[1, 2].map((n) => segment(`简历原文：${personId}${n}`, { personId })),
		);
		// 穿插着给，合批只看有没有原文，结果仍按给的顺序。
		const mixed = [
			...structured.slice(0, 7),
			...described,
			...structured.slice(7),
		];
		const out = await assess(mixed);
		assert.equal(out.length, mixed.length);
		assert.ok(out.every((r) => r?.verdict === "fit"));
		assert.deepEqual(
			texts().toSorted((a, b) => b.length - a.length || (a < b ? -1 : 1)),
			[
				structured.slice(0, 12).map((s) => s.text),
				structured.slice(12).map((s) => s.text),
				["简历原文：丙1", "简历原文：丙2"],
				["简历原文：乙1", "简历原文：乙2"],
			].toSorted((a, b) => b.length - a.length || (a < b ? -1 : 1)),
		);
	} finally {
		restore();
	}
});

test("跨人合批时，标签与判据依次过每个人的遮蔽，各段文本过本人的遮蔽", async () => {
	const { asked, restore } = answering(() => ({
		...yes,
		reason: "与合成某乙共事",
	}));
	const redactOf = (name: string, id: string) =>
		blindRedactor({ names: [name], empId: id, personId: id });
	try {
		const out = await assess(
			[
				segment("岗位：平台，合成某甲 YQ901", {
					personId: "YQ901",
					redact: redactOf("合成某甲", "YQ901"),
				}),
				segment("岗位：平台，合成某乙 YQ902", {
					personId: "YQ902",
					redact: redactOf("合成某乙", "YQ902"),
				}),
				segment("岗位：平台，13800000000", { personId: "YQ903" }),
			],
			undefined,
			{
				label: "接替合成某甲",
				criterion: "与合成某乙（YQ902）或合成某甲（YQ901）做过同样的平台",
			},
		);
		assert.equal(asked.length, 1);
		assert.doesNotMatch(
			JSON.stringify(asked),
			/合成某甲|合成某乙|YQ90|13800000000/,
		);
		assert.match(asked[0]?.criterion ?? "", /做过同样的平台/);
		assert.equal(out[1]?.reason, null, "理由里带出本人姓名的不留");
	} finally {
		restore();
	}
});

test("跨人合批两次不成后逐段各问一次，一段坏不拖累同批的其他人；带原文的不拆", async () => {
	const { asked, restore } = answering((text) =>
		text.includes("坏") ? null : yes,
	);
	try {
		const out = await assess([
			segment("岗位：好一", { personId: "A" }),
			segment("岗位：坏", { personId: "B" }),
			segment("岗位：好二", { personId: "C" }),
		]);
		assert.deepEqual(
			out.map((r) => r?.verdict ?? null),
			["fit", null, "fit"],
		);
		assert.deepEqual(
			asked.map((r) => r.segments.length),
			[3, 3, 1, 1, 1, 1],
			"合批两次、好的各一次、坏的那段再两次",
		);
		asked.length = 0;
		assert.deepEqual(
			await assess([segment("简历原文：坏"), segment("简历原文：好")]),
			[null, null],
		);
		assert.equal(asked.length, 2);
	} finally {
		restore();
	}
});

test("一次核验的并发上限由调用方给，合批与逐段重问都受它约束", async () => {
	let running = 0;
	let peak = 0;
	const restore = answerChat(async (_, prompt) => {
		peak = Math.max(peak, ++running);
		await new Promise((resolve) => setTimeout(resolve, 5));
		running--;
		const { segments } = JSON.parse(prompt) as Prompted;
		return {
			items: segments.length > 1 ? [] : [{ n: 1, ...yes }],
		};
	});
	try {
		const out = await assess(
			[
				...Array.from({ length: 12 }, (_, i) =>
					segment(`岗位：丁${i}`, { personId: `${i}` }),
				),
				...Array.from({ length: 6 }, (_, i) =>
					segment(`简历原文：戊${i}`, { personId: `戊${i}` }),
				),
			],
			{ limit: gate(2) },
		);
		assert.ok(out.every((r) => r?.verdict === "fit"));
		assert.equal(peak, 2);
	} finally {
		restore();
	}
});

test("同一版本、判据与内容的段并发只调一次；一方取消不打断另一方，全部取消后重新发起", async () => {
	const segments = [segment(text), segment(`${text}补充`)];
	const ask = (signal?: AbortSignal, own = segments, version = "shared") =>
		assess(own, { signal }, { version });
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
		const overlapping = ask(undefined, segments.slice(1));
		await entered.promise;
		leaving.abort(new Error("关掉了页签"));
		await assert.rejects(left, /关掉了页签/);
		hold.resolve();
		assert.deepEqual(
			(await stayed).map((r) => r?.verdict),
			["fit", "unfit"],
		);
		assert.deepEqual(
			(await overlapping).map((r) => r?.verdict),
			["unfit"],
			"只要其中一段的请求共用同一次调用",
		);
		assert.equal(calls, 1);
		assert.equal((await ask(undefined, segments, "other-version")).length, 2);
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

test("同一次请求里内容相同的段只问一次，每一处都拿到结论", async () => {
	const { asked, restore } = answering(() => yes);
	try {
		const same = segment("岗位：同一段");
		const out = await assess([
			same,
			{ ...same, personId: "另一人" },
			segment("岗位：另一段"),
		]);
		assert.deepEqual(
			out.map((r) => r?.verdict),
			["fit", "fit", "fit"],
		);
		assert.deepEqual(
			asked.map((r) => r.segments.length),
			[2],
		);
	} finally {
		restore();
	}
});

test("失败不留存：同一段下一次重新核验", async () => {
	const segments = [segment(text)];
	let calls = 0;
	const restore = answerChat(() => ({
		items: ++calls <= 2 ? [] : [{ n: 1, verdict: "unfit" }],
	}));
	try {
		assert.deepEqual(await assess(segments), [null]);
		assert.equal((await assess(segments))[0]?.verdict, "unfit");
		assert.equal(calls, 3);
	} finally {
		restore();
	}
});
