import assert from "node:assert/strict";
import { after, mock, test } from "node:test";
import { gate } from "#/kernel/concurrent";
import { blindRedactor } from "#/kernel/redaction";
import {
	AssessmentStream,
	answerChat,
	ModelFault,
	segmentNumber,
	setup,
} from "./fixture";

const teardown = await setup();
after(teardown);
const {
	sharedRedactor,
	assessorOf,
	assessSegments,
	batchesOf,
	chunksOf,
	excerpt,
} = await import("#/agents/search/assess");
type Segment = Parameters<typeof assessSegments>[0]["segments"][number];
type Watch = Parameters<typeof assessSegments>[1];

const text = "岗位：系统工程师\n简历原文：独立负责\n  平台建设，跟进发布。";
const input = { criterion: "负责平台建设" };
const testAssessor = (version: string) =>
	assessorOf({ version, ...input, redactShared: sharedRedactor([]) });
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
	criterion: string;
	segments: { n: number; text: string }[];
};
/** 记下每次请求，按文本逐段作答；答 null 的段整次请求都不成，答 ModelFault 时端点拒绝这次请求。 */
function answering(answer: (text: string) => object | null) {
	const asked: Prompted[] = [];
	const restore = answerChat((_, prompt) => {
		const request = JSON.parse(prompt) as Prompted;
		asked.push(request);
		const items = request.segments.map(({ n, text }) => {
			const item = answer(text);
			return item instanceof ModelFault || item === null
				? item
				: { n, ...item };
		});
		return (
			items.find((item) => item instanceof ModelFault) ?? {
				elements: items.includes(null) ? [] : items,
			}
		);
	});
	return {
		asked,
		restore,
		texts: () => asked.map((r) => r.segments.map((s) => s.text)),
	};
}
const yes = { quote: null, verdict: "fit", score: 90, reason: "本人负责" };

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

test("容忍额外字段，按编号恢复三态，剥离编造内容，分数归到 5 分档；送出去的只有判据与遮过的经历", async () => {
	let prompt = "";
	const restore = answerChat((_, body) => {
		prompt = body;
		return {
			extra: true,
			elements: [
				{
					n: segmentNumber(body, 2),
					verdict: "unfit",
					score: 1,
					quote: "跟进发布",
					reason: "仅跟进发布",
				},
				{
					n: segmentNumber(prompt),
					verdict: "fit",
					score: 99,
					quote: "平台建设",
					reason: "独立负责平台建设",
					extra: 1,
				},
				{
					n: segmentNumber(body, 1),
					verdict: "borderline",
					score: 32,
					quote: "并未出现",
					reason: "职责边界不清",
				},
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
			[text, text, `${text}合成某甲 YQ567 13800000000 a@demo.invalid`].map(
				(t) => segment(t, { redact }),
			),
		);
		assert.doesNotMatch(prompt, /合成某甲|YQ567|13800000000|demo.invalid/);
		assert.deepEqual(Object.keys(JSON.parse(prompt)), [
			"criterion",
			"segments",
		]);
		assert.deepEqual(out, [
			{
				verdict: "fit",
				score: 100,
				quote: "平台建设",
				reason: "独立负责平台建设",
			},
			{
				verdict: "borderline",
				score: 30,
				quote: null,
				reason: "职责边界不清",
			},
			{ verdict: "unfit", score: null, quote: null, reason: "仅跟进发布" },
		]);
	} finally {
		restore();
	}
});

test("每一档都要有一句干净的理由：缺了、只有空白、带人名工号联系方式或处理过程的，一律退回重答", async () => {
	const redact = blindRedactor({
		names: ["合成某甲"],
		empId: "YQ567",
		personId: "synthetic-person",
	});
	const bad = [
		undefined,
		null,
		"",
		"  ",
		"合成某甲做过",
		"工号ＹＱ５６７做过",
		"联系 a@demo.invalid",
		"查询理解后命中条件表",
	];
	const verdicts = [
		{ verdict: "fit", score: 90 },
		{ verdict: "borderline", score: 40 },
		{ verdict: "unfit", score: null },
	];
	for (const item of verdicts)
		for (const reason of bad) {
			let calls = 0;
			const restore = answerChat((_, prompt) => ({
				elements: [
					{
						n: segmentNumber(prompt),
						quote: null,
						...item,
						reason: ++calls === 1 ? reason : "负责平台建设",
					},
				],
			}));
			try {
				const [result] = await assess([segment(text, { redact })]);
				assert.equal(result?.reason, "负责平台建设");
				assert.equal(result?.verdict, item.verdict);
				assert.equal(calls, 2, `${item.verdict} ${reason}`);
			} finally {
				restore();
			}
		}
});

test("补问按段、拒收按次数计数，日志不含编号、原文、理由或登记信息", async () => {
	const { observeAssessments, logAssessment } = await import(
		"#/agents/search/assessment-metrics"
	);
	const { mock: logged } = mock.method(console, "info", () => {});
	const bad = [
		{ reason: "   " },
		{ reason: "合成某甲负责" },
		{ reason: "模型判定该人符合" },
		{ score: 74 },
		{ verdict: "未知" },
	];
	const redact = blindRedactor({
		names: ["合成某甲"],
		empId: "YQ999",
		personId: "synthetic-person",
	});
	let calls = 0;
	const restore = answerChat((_, prompt) => {
		const { segments } = JSON.parse(prompt) as Prompted;
		const first = ++calls === 1;
		return {
			elements: segments.map(({ n }, i) => ({
				n,
				...yes,
				...(first ? bad[i] : i === 4 ? { n: 1 } : {}),
			})),
		};
	});
	try {
		observeAssessments(logAssessment);
		const answers = await assess(
			bad.map((_, i) => segment(text + i, { redact })),
		);
		assert.equal(calls, 2);
		assert.deepEqual(
			answers.map((answer) => answer?.verdict ?? null),
			["fit", "fit", "fit", "fit", null],
		);
		assert.equal(logged.callCount(), 1);
		const [line, ...rest] = logged.calls[0]?.arguments ?? [];
		assert.deepEqual(rest, []);
		assert.deepEqual(JSON.parse(line), {
			event: "assessment",
			emptyReason: 1,
			sensitiveReason: 1,
			internalReason: 1,
			invalidScore: 1,
			invalidShape: 1,
			invalidNumber: 1,
			retried: 5,
			unreturned: 1,
			exhausted: 1,
		});
	} finally {
		observeAssessments(null);
		logged.restore();
		restore();
	}
});

test("漏号与越界编号、段外分数都退回重答，两次不成则没有结论", async () => {
	const item = {
		quote: null,
		verdict: "borderline",
		score: 1,
		reason: "部分相关",
	};
	let calls = 0;
	const restore = answerChat((_, prompt) => ({
		elements: ++calls === 1 ? [] : [{ n: segmentNumber(prompt), ...item }],
	}));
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
	for (const bad of [{ ...item, n: 2 }, ...outOfBand]) {
		calls = 0;
		const restore = answerChat((_, prompt) => {
			calls++;
			return { elements: [{ n: segmentNumber(prompt), ...bad }] };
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
	const restore = answerChat((_, prompt) => ({
		elements: [
			{
				n: segmentNumber(prompt),
				verdict: "fit",
				score: 85,
				quote: end,
				reason: "𠮷".repeat(81),
			},
		],
	}));
	try {
		const [result] = await assess([segment(text + "材料".repeat(8000) + end)]);
		assert.equal(result?.quote, end);
		assert.equal(
			result?.reason,
			`${"𠮷".repeat(29)}…`,
			"按字截，不把一个字切成两半",
		);
	} finally {
		restore();
	}
});

test("简历摘录与业务理由允许模型和工具；经历或判据里本来就写着的词可以用在理由里", async () => {
	const quote = "主导大语言模型训练和研发工具链建设";
	const reasons = ["负责大模型训练和工具链交付", "负责把模型接进业务"];
	const restore = answerChat((_, prompt) => ({
		elements: reasons.map((reason, i) => ({
			n: segmentNumber(prompt, i),
			verdict: "fit",
			score: 90,
			quote,
			reason,
		})),
	}));
	try {
		const out = await assess([
			segment(`简历原文：${quote}`),
			segment(`简历原文：${quote}，把模型接进业务`),
		]);
		assert.deepEqual(
			out.map((r) => [r?.quote, r?.reason]),
			reasons.map((reason) => [quote, reason]),
		);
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
			assert.equal(new Set(segments.map((s) => s.n)).size, segments.length);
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

const PII =
	/合成人[一二三四五六七八九十]|合成人丁|YQ\d|ＹＱ|１３８|13800000000|demo\.invalid/;
const DIGITS = "一二三四五六七八九十";
const nameAt = (i: number) =>
	`合成人${i >= 10 ? "丁" : ""}${DIGITS[i % 10] ?? ""}`;
/** 每人一段，正文里带着本人姓名、全角工号与手机号。 */
const crowd = (count: number, body: (i: number) => string) =>
	Array.from({ length: count }, (_, i) => {
		const id = `YQ${100 + i}`;
		return segment(
			`${body(i)}，${nameAt(i)} ＹＱ${100 + i} 13800000000 synthetic${i}@demo.invalid`,
			{
				personId: id,
				redact: blindRedactor({ names: [nameAt(i)], empId: id, personId: id }),
			},
		);
	});
/** 判据里点了好几个人：排在前面的、排在后一批里的，工号半角全角都有。 */
const naming = (...at: number[]) =>
	`与${at.map((i) => `${nameAt(i)}（ＹＱ${100 + i}、YQ${100 + i}）`).join("、")}做过同样的平台`;

test("十三人以上跨批：每一批的判据与正文都看不到任何一批里的人，全角工号也不例外", async () => {
	const { asked, restore } = answering(() => yes);
	try {
		const out = await assess(
			crowd(14, (i) => `岗位：平台${i}`),
			undefined,
			{ criterion: naming(0, 5, 12, 13) },
		);
		assert.ok(out.every((r) => r?.verdict === "fit"));
		assert.deepEqual(asked.map((r) => r.segments.length).sort(), [12, 2]);
		for (const request of asked) {
			assert.doesNotMatch(JSON.stringify(request), PII);
			assert.match(request.criterion, /做过同样的平台/);
		}
		assert.equal(new Set(asked.map((r) => r.criterion)).size, 1);
	} finally {
		restore();
	}
});

test("带原文与不带原文的人混在一起：单独读一个人的那一批，判据里也没有别人", async () => {
	const { asked, restore } = answering(() => yes);
	try {
		const people = crowd(9, (i) =>
			i % 3 === 0 ? `简历原文：平台${i}` : `岗位：平台${i}`,
		);
		await assess(people, undefined, { criterion: naming(0, 1, 3, 8) });
		assert.deepEqual(asked.map((r) => r.segments.length).sort(), [1, 1, 1, 6]);
		for (const request of asked)
			assert.doesNotMatch(JSON.stringify(request), PII);
	} finally {
		restore();
	}
});

test("合批缺答后逐段补问：每一次重问都用同一份遮过的判据", async () => {
	const { asked, restore } = answering(() => null);
	try {
		const out = await assess(
			crowd(13, (i) => `岗位：平台${i}`),
			undefined,
			{ criterion: naming(0, 6, 12) },
		);
		assert.ok(out.every((r) => r === null));
		assert.deepEqual(
			asked.map((r) => r.segments.length).sort((a, b) => b - a),
			[12, ...Array(12 + 2).fill(1)],
			"十二段的一批只补缺一次；只有一段的那批问两次，不再拆",
		);
		for (const request of asked)
			assert.doesNotMatch(JSON.stringify(request), PII);
		assert.equal(new Set(asked.map((r) => r.criterion)).size, 1);
	} finally {
		restore();
	}
});

test("理由里带出别的批里的人也不收，退回重答", async () => {
	const seen = new Set<string>();
	const { restore } = answering((text) => {
		const first = !seen.has(text);
		seen.add(text);
		// 第一批的理由里写了第二批的人。
		return { ...yes, reason: first ? `与${nameAt(12)}共事` : "本人负责" };
	});
	try {
		const out = await assess(crowd(13, (i) => `岗位：平台${i}`));
		assert.ok(out.every((r) => r?.reason === "本人负责"));
	} finally {
		restore();
	}
});

const someone = (name: string, id: string) =>
	blindRedactor({ names: [name], empId: id, personId: id });

test("经历里写着这次核验里的别人：跨人合批的段连别人的登记信息一起遮掉，哪怕他不在这一批里", async () => {
	const { asked, restore } = answering(() => yes);
	const outside = someone("合成人丁", "YQ999");
	try {
		const batch = [
			segment("岗位：接替合成人丁（ＹＱ９９９）的平台负责人", {
				personId: "甲",
				redact: someone("合成人一", "YQ100"),
			}),
			segment("部门：合成人一工作室\n岗位：平台", {
				personId: "乙",
				redact: someone("合成人二", "YQ101"),
			}),
		];
		const answers: unknown[] = [];
		await assessorOf({
			version: "structured",
			criterion: "接替过合成人丁",
			redactShared: sharedRedactor([
				...batch.flatMap((s) => s.redact ?? []),
				outside,
			]),
		})(batch, (_, given) => answers.push(...given));
		assert.equal(answers.length, 2);
		assert.equal(asked.length, 1);
		assert.doesNotMatch(JSON.stringify(asked), /合成人|YQ\d|ＹＱ/);
		assert.match(asked[0]?.segments[0]?.text ?? "", /平台负责人/);
	} finally {
		restore();
	}
});

test("回答带着登记姓名被退回重答时，第二次请求里也没有这个名字，全角工号同样遮掉", async () => {
	const requests: string[] = [];
	const restore = answerChat((_, prompt, request) => {
		requests.push(JSON.stringify(request));
		return {
			elements: [
				{
					n: segmentNumber(prompt),
					...yes,
					reason:
						requests.length === 1 ? "合成人丁（ＹＱ９９９）带过" : "本人负责",
				},
			],
		};
	});
	try {
		const answers: unknown[] = [];
		await assessorOf({
			version: "echo",
			...input,
			redactShared: sharedRedactor([someone("合成人丁", "YQ999")]),
		})([segment("岗位：平台")], (_, given) => answers.push(...given));
		assert.equal(requests.length, 2);
		assert.doesNotMatch(requests[1] ?? "", /带过/, "原回答不再带入补问");
		assert.doesNotMatch(requests.join(""), /合成人丁|YQ999|ＹＱ９９９/);
		assert.partialDeepStrictEqual(answers, [{ reason: "本人负责" }]);
	} finally {
		restore();
	}
});

test("接上别人在途的那次请求：理由里写着自己这边的人就不收，自己另问；另问也不干净则没有结论", async () => {
	const shared = segment("岗位：共用的一段", {
		personId: "甲",
		redact: someone("合成人一", "YQ100"),
	});
	for (const again of ["本人负责", "接替合成人二"]) {
		const held = Promise.withResolvers<void>();
		const entered = Promise.withResolvers<void>();
		let calls = 0;
		const restore = answerChat(async (_, prompt) => {
			if (++calls > 1)
				return {
					elements: [{ n: segmentNumber(prompt), ...yes, reason: again }],
				};
			entered.resolve();
			await held.promise;
			// 第一次请求不知道合成人二是谁，没能遮掉。
			return {
				elements: [
					{ n: segmentNumber(prompt), ...yes, reason: "接替合成人二" },
				],
			};
		});
		const ask = async (...redactors: ((text: string) => string)[]) => {
			const given: unknown[] = [];
			await assessorOf({
				version: `join-${again}`,
				...input,
				redactShared: sharedRedactor(redactors),
			})([shared], (_, answers) => {
				given.push(...answers);
			});
			return given;
		};
		try {
			const own = someone("合成人一", "YQ100");
			const first = ask(own);
			await entered.promise;
			const joined = ask(own, someone("合成人二", "YQ101"));
			held.resolve();
			const firstOut = await first;
			assert.partialDeepStrictEqual(firstOut, [{ reason: "接替合成人二" }]);
			const given = await joined;
			if (again === "本人负责") {
				assert.partialDeepStrictEqual(given, [{ reason: "本人负责" }]);
				assert.equal(calls, 2);
			} else {
				assert.deepEqual(given, ["unanswered"]);
				assert.equal(calls, 3);
			}
		} finally {
			held.resolve();
			restore();
		}
	}
});

test("一批里有的接上别人在途的、有的自己新发：自己那份读完就交出，不等别人那次", async () => {
	const held = Promise.withResolvers<void>();
	const entered = Promise.withResolvers<void>();
	const restore = answerChat(async (_, prompt) => {
		if (prompt.includes("卡住")) {
			entered.resolve();
			await held.promise;
		}
		return { elements: [{ n: segmentNumber(prompt), ...yes }] };
	});
	const [a, b] = [segment("岗位：卡住"), segment("岗位：不卡")];
	const assessor = testAssessor("groups");
	const settled: string[] = [];
	const leaving = new AbortController();
	const both = Promise.withResolvers<void>();
	try {
		const first = assessor([a], () => {});
		await entered.promise;
		const second = assessor(
			[a, b],
			(own) => {
				settled.push(...own.map((s) => s.text));
				both.resolve();
			},
			{ signal: leaving.signal },
		);
		await both.promise;
		assert.deepEqual(settled, ["岗位：不卡"]);
		leaving.abort(new Error("走了"));
		await assert.rejects(second, /走了/);
		held.resolve();
		await first;
		assert.deepEqual(settled, ["岗位：不卡"]);
	} finally {
		held.resolve();
		restore();
	}
});

test("理由拒绝说处理过程，但放行各类业务模型说法；经历或判据里本来就写着的原词可沿用", async () => {
	for (const [criterion, reason, kept] of [
		["大模型训练", "模型判定符合", false],
		["大模型训练", "大模型判定符合", false],
		["做过大模型训练", "经模型核对后符合", false],
		["负责平台建设", "根据模型的判断，符合要求", false],
		["负责平台建设", "工具显示未提供相关经历", false],
		["负责平台建设", "根据内部工具返回的结果，符合要求", false],
		["负责平台建设", "经核对，符合要求", false],
		["负责平台建设", "系统判定符合要求", false],
		["负责平台建设", "AI判断无相关经历", false],
		["大模型训练", "工具调用返回符合", false],
		["负责平台建设", "库里未记录相关经历", false],
		["负责平台建设", "经核对简历符合要求", false],
		["大模型训练", "做过大模型训练", true],
		["大模型训练", "负责模型输出评估与上线", true],
		[
			"从事数据仓库或数据模型建设",
			"岗位为数仓开发工程师，职能明确指向数仓模型与入仓链路开发。",
			true,
		],
		["从事数据仓库建设", "亲手开发数仓ETL与明细表模型，属入仓链路建设。", true],
		["数据模型建设", "负责维度模型与物理模型设计", true],
		["负责把模型接进业务", "把模型接进业务", true],
		["负责把ＡＩ模型接进业务", "把模型接进业务", true],
	] as const) {
		const restore = answerChat((_, prompt) => ({
			elements: [{ n: segmentNumber(prompt), ...yes, reason }],
		}));
		try {
			const [result] = await assess([segment("岗位：算法")], undefined, {
				criterion,
			});
			assert.equal(
				result?.reason ?? null,
				kept ? reason : null,
				`${criterion} / ${reason}`,
			);
		} finally {
			restore();
		}
	}
});

test("跨人合批缺答后逐段各补一次，一段坏不拖累同批的其他人；带原文的不拆", async () => {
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
			[3, 1, 1, 1],
			"合批一次，再逐段各一次",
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

test("端点出错时不拆开重问：密钥不对只发一次，限流与服务故障只有原请求自己的那次重发", async () => {
	for (const [status, requests] of [
		[401, 1],
		[403, 1],
		[429, 2],
		[500, 2],
		[503, 2],
	] as const) {
		const { asked, restore } = answering(() => new ModelFault(status));
		try {
			const batch = Array.from({ length: 12 }, (_, i) =>
				segment(`岗位：己${i}`, { personId: `${i}` }),
			);
			const answers: unknown[] = [];
			await testAssessor("fault")(batch, (_, given) => answers.push(...given));
			assert.deepEqual(
				answers,
				batch.map(() => (requests === 1 ? "denied" : "endpoint")),
			);
			assert.deepEqual(
				asked.map((r) => r.segments.length),
				Array(requests).fill(12),
				`${status}`,
			);
		} finally {
			restore();
		}
	}
});

test("被拒绝时先通知停手、再让出名额：排在后面的请求没有空档可钻；别的故障不通知", async () => {
	for (const [status, expected] of [
		[401, ["停手", "让出"]],
		[403, ["停手", "让出"]],
		[500, ["让出"]],
	] as const) {
		const { restore } = answering(() => new ModelFault(status));
		try {
			const log: string[] = [];
			await testAssessor("denied")([segment("岗位：被拒绝")], () => {}, {
				onDenied: () => log.push("停手"),
				limit: async (work) => {
					try {
						return await work();
					} finally {
						log.push("让出");
					}
				},
			});
			assert.deepEqual(log, expected, `${status}`);
		} finally {
			restore();
		}
	}
});

test("端点超时也不拆开重问；没配置端点时一次都不发", async () => {
	const previous = process.env.LLM_ASSESS_TIMEOUT_MS;
	process.env.LLM_ASSESS_TIMEOUT_MS = "60";
	const batch = ["甲", "乙"].map((id) =>
		segment(`岗位：超时${id}`, { personId: id }),
	);
	const sizes: number[] = [];
	const held = Promise.withResolvers<void>();
	const restore = answerChat(async (_, prompt) => {
		sizes.push((JSON.parse(prompt) as Prompted).segments.length);
		await held.promise;
		return { elements: [] };
	});
	const answers: unknown[] = [];
	const settle = (_: unknown, given: readonly unknown[]) =>
		answers.push(...given);
	try {
		await testAssessor("slow")(batch, settle);
		assert.deepEqual(answers, ["endpoint", "endpoint"]);
		assert.ok(sizes.length > 0 && sizes.every((n) => n === 2));

		sizes.length = 0;
		answers.length = 0;
		const url = process.env.LLM_BASE_URL;
		delete process.env.LLM_BASE_URL;
		try {
			await testAssessor("none")(batch, settle);
		} finally {
			process.env.LLM_BASE_URL = url;
		}
		assert.deepEqual(answers, ["denied", "denied"]);
		assert.equal(sizes.length, 0);
	} finally {
		held.resolve();
		if (previous === undefined) delete process.env.LLM_ASSESS_TIMEOUT_MS;
		else process.env.LLM_ASSESS_TIMEOUT_MS = previous;
		restore();
	}
});

test("切出来的批就是发出去的请求：不同的人的短段合在一起，带原文的各归各的人", () => {
	const mixed = [
		...Array.from({ length: 13 }, (_, i) =>
			segment(`岗位：庚${i}`, { personId: `庚${i}` }),
		),
		...Array.from({ length: 7 }, (_, i) =>
			segment(`简历原文：辛${i}`, { personId: "辛" }),
		),
		segment("简历原文：壬", { personId: "壬" }),
	];
	const batches = batchesOf(mixed);
	assert.deepEqual(
		batches.map((b) => b.length),
		[12, 1, 6, 1, 1],
	);
	for (const batch of batches)
		if (batch.some((s) => s.hasDescription))
			assert.equal(new Set(batch.map((s) => s.personId)).size, 1);
	assert.deepEqual(new Set(batches.flat()), new Set(mixed));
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
			elements:
				segments.length > 1 ? [] : [{ n: segmentNumber(prompt), ...yes }],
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
	const answer = (prompt: string) => ({
		elements: [
			{ n: segmentNumber(prompt), ...yes, quote: "平台建设" },
			{
				n: segmentNumber(prompt, 1),
				verdict: "unfit",
				score: null,
				quote: null,
				reason: "没有做过",
			},
		],
	});
	let calls = 0;
	let hold = Promise.withResolvers<void>();
	let entered = Promise.withResolvers<void>();
	const restore = answerChat(async (_, prompt) => {
		calls++;
		entered.resolve();
		await hold.promise;
		return answer(prompt);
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

test("失败不留存：下次还可以核验同一段", async () => {
	const segments = [segment(text)];
	let calls = 0;
	const restore = answerChat((_, prompt) => ({
		elements:
			++calls <= 2
				? []
				: [
						{
							n: segmentNumber(prompt),
							verdict: "unfit",
							score: null,
							quote: null,
							reason: "没有做过",
						},
					],
	}));
	try {
		assert.deepEqual(await assess(segments), [null]);
		assert.equal((await assess(segments))[0]?.verdict, "unfit");
		assert.equal(calls, 3);
	} finally {
		restore();
	}
});

test("编号重复或越界时已完成的段不改判，余下只补缺，非法编号之后的结果不消费", async () => {
	for (const kind of [
		"重复",
		"坏项重复",
		"越界",
		"非法分数",
		"漏字段",
		"编号丢失",
	]) {
		const asked: Prompted[] = [];
		const restore = answerChat((_, body) => {
			const request = JSON.parse(body) as Prompted;
			asked.push(request);
			const [a, b, c] = request.segments;
			if (!a) throw new Error("空请求");
			if (!b || !c) return { elements: [{ n: a.n, ...yes, score: 85 }] };
			const bad =
				kind === "坏项重复"
					? { n: a.n, ...yes, score: "90" }
					: kind === "漏字段"
						? { n: b.n, verdict: "fit", reason: "负责" }
						: kind === "编号丢失"
							? yes
							: kind === "非法分数"
								? { n: b.n, ...yes, score: 4 }
								: { n: kind === "重复" ? a.n : 1, ...yes, score: 75 };
			return {
				elements: [{ n: a.n, ...yes }, bad, { n: c.n, ...yes, score: 100 }],
			};
		});
		try {
			const out = await assess(["甲", "乙", "丙"].map((t) => segment(t)));
			assert.deepEqual(
				out.map((r) => r?.score),
				[90, 85, kind === "非法分数" || kind === "漏字段" ? 100 : 85],
			);
			assert.deepEqual(
				asked
					.slice(1)
					.flatMap((r) => r.segments.map((s) => s.text))
					.sort(),
				kind === "非法分数" || kind === "漏字段" ? ["乙"] : ["乙", "丙"].sort(),
			);
			const ids = asked[0]?.segments.map((s) => s.n) ?? [];
			for (const n of ids)
				assert.ok(n >= 100 && n <= 999 && !ids.includes(n + 1));
			assert.equal(new Set(ids).size, 3);
		} finally {
			restore();
		}
	}
});

test("同一请求尚未结束时，首段的所有引用和在途借用者已拿到结论，直到流结束才释放并发名额", async () => {
	const assessor = testAssessor("per-key");
	const a = segment("甲"),
		b = segment("乙");
	const hold = Promise.withResolvers<void>();
	const started = Promise.withResolvers<void>();
	const output = Promise.withResolvers<void>();
	let calls = 0,
		freed = false;
	const restore = answerChat((_, body) => {
		calls++;
		const { segments } = JSON.parse(body) as Prompted;
		return new AssessmentStream(
			(async function* () {
				started.resolve();
				await output.promise;
				yield '{"elements":[' +
					JSON.stringify({ n: segments[0]?.n, ...yes }) +
					',{"n":';
				await hold.promise;
				yield `${JSON.stringify({ n: segments[1]?.n, ...yes }).slice(5)}]}`;
			})(),
		);
	});
	try {
		const landed = Promise.withResolvers<void>();
		const delivered: string[][] = [];
		const own = assessor(
			[a, { ...a, personId: "另一个" }, b],
			(rows) => {
				delivered.push(rows.map((row) => row.text));
				landed.resolve();
			},
			{
				limit: async (work) => {
					try {
						return await work();
					} finally {
						freed = true;
					}
				},
			},
		);
		await started.promise;
		const borrowed = assessor([a], (_, answers) =>
			assert.partialDeepStrictEqual(answers, [{ score: 90 }]),
		);
		output.resolve();
		try {
			await Promise.all([landed.promise, borrowed]);
			assert.deepEqual(delivered, [["甲", "甲"]]);
			assert.equal(freed, false);
		} finally {
			hold.resolve();
			await own;
		}
		assert.equal(calls, 1);
		assert.equal(freed, true);
		assert.deepEqual(delivered, [["甲", "甲"], ["乙"]]);
	} finally {
		restore();
		hold.resolve();
		output.resolve();
	}
});

test("初次请求遇端点故障重发一次，补缺遇故障不再重发", async () => {
	let calls = 0;
	const restore = answerChat(() =>
		++calls === 2 ? { elements: [] } : new ModelFault(503),
	);
	try {
		assert.deepEqual(await assess([segment("岗位：巡检")]), [null]);
		assert.equal(calls, 3);
	} finally {
		restore();
	}
});

test("首段写入失败时，写入期间到达的后续段仍独立交付", async () => {
	const writing = Promise.withResolvers<void>();
	const restore = answerChat(
		(_, prompt) =>
			new AssessmentStream(
				(async function* () {
					const { segments } = JSON.parse(prompt) as Prompted;
					const [first, ...rest] = segments.map(({ n }) =>
						JSON.stringify({ n, ...yes }),
					);
					yield `{"elements":[${first},{`;
					await writing.promise;
					yield `${rest.join(",").slice(1)}]}`;
				})(),
			),
	);
	const saved: string[] = [];
	try {
		await assert.rejects(
			testAssessor("failed-write")(
				["甲", "乙", "丙"].map((t) => segment(t)),
				async (rows) => {
					if (rows[0]?.text === "甲") {
						writing.resolve();
						await new Promise((resolve) => setTimeout(resolve, 10));
						throw new Error("合成写入失败");
					}
					saved.push(...rows.map((r) => r.text));
				},
			),
			/合成写入失败/,
		);
		assert.deepEqual(saved, ["乙", "丙"]);
	} finally {
		writing.resolve();
		restore();
	}
});
