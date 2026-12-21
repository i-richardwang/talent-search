import assert from "node:assert/strict";
import { after, test } from "node:test";
import { blindText } from "#/kernel/resume";
import { answerChat, setup } from "./fixture";

const teardown = await setup();
after(teardown);
const { assessPersonCondition, excerpt } = await import(
	"#/agents/search/assess"
);
const text = "岗位：系统工程师\n简历原文：独立负责\n  平台建设，跟进发布。";
const input = { label: "平台", criterion: "负责平台建设", segments: [text] };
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
		const out = await assessPersonCondition({
			...input,
			redact: (text) => blindText(text, ["合成某甲", "YQ567"]),
			segments: [
				text,
				text,
				text,
				`${text}合成某甲 YQ567 13800000000 a@demo.invalid`,
			],
		});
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
		assert.equal((await assessPersonCondition(input))[0]?.score, 1);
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
			await assert.rejects(assessPersonCondition(input));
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
		const [result] = await assessPersonCondition({
			...input,
			segments: [text + "材料".repeat(8000) + end],
		});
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
		const out = await assessPersonCondition({
			...input,
			segments: Array(2).fill(`简历原文：${quote}`),
		});
		assert.equal(out[0]?.quote, quote);
		assert.equal(out[0]?.reason, reason);
		assert.equal(out[1]?.reason, null);
	} finally {
		restore();
	}
});
