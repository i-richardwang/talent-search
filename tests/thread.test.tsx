import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { parseQuery } from "#/capabilities/search/query-syntax";
import { internalWordsIn } from "#/kernel/internal-words";
import type { AttemptFault } from "#/kernel/search/attempt-fault";
import type { ThreadTurn } from "#/kernel/search/explain";
import type { TurnNotes } from "#/kernel/search/intent";
import type { FoundTrace, TraceStep } from "#/kernel/search/trace";
import type { Progress } from "#/kernel/search/turn";
import {
	answerAt,
	stepFindings,
	Thread,
} from "#/routes/s/$turnId/-components/thread";
import { visibleText } from "./render";
import { routed } from "./routed";

type Round = {
	said: string | null;
	spec: string | null;
	notes?: TurnNotes | null;
	trace?: TraceStep[] | null;
	settled?: boolean;
};

function turns(rounds: Round[]): ThreadTurn[] {
	return rounds.map((r, i) => ({
		id: `t${i}`,
		title: rounds[0]?.said ?? null,
		said: r.said,
		spec: r.spec === null ? null : { conditions: parseQuery(r.spec) },
		notes: r.notes ?? null,
		trace: r.trace ?? null,
		startedAt: null,
		fault: null,
		settled: r.settled ?? r.spec !== null,
		at: 0,
		explained: {},
	}));
}

async function seen(
	rounds: Round[],
	{
		understanding = true,
		waiting = false,
		progress = null,
		fault = null,
		onRetry = () => {},
		viewing = rounds.length - 1,
	}: {
		understanding?: boolean;
		waiting?: boolean;
		progress?: Progress | null;
		fault?: AttemptFault | null;
		onRetry?: () => void;
		viewing?: number;
	} = {},
) {
	const chain = turns(rounds);
	const latest = chain.pop();
	assert.ok(latest, "至少一轮");
	const html = await routed(
		() => (
			<Thread
				earlier={chain}
				fault={fault}
				latest={latest}
				onAnswer={() => true}
				onQuery={() => true}
				onRetry={onRetry}
				progress={progress}
				understanding={understanding}
				viewing={`t${viewing}`}
				waiting={waiting}
			/>
		),
		{ path: "/s/$turnId", url: "/s/t9" },
	);
	return { text: visibleText(html), html };
}

describe("后面每一轮", () => {
	test("复述那段需求，说出添加了什么、移除了什么", async () => {
		const { text } = await seen([
			{ said: "算法，最好字节的", spec: "算法, +company:字节" },
			{ said: "再加上带过团队的，不用非得是字节", spec: "算法, 带团队" },
		]);
		assert.match(text, /再加上带过团队的，不用非得是字节/);
		assert.match(text, /已添加：\s*带团队\s*已移除 字节（加分）/);
	});

	test("条件没动也说出来：不是没反应", async () => {
		const { text } = await seen([
			{ said: "算法", spec: "算法" },
			{ said: "就这样", spec: "算法" },
		]);
		assert.match(text, /搜索条件未变/);
	});

	test("还在理解时只有那段需求和进行中，不猜变化", async () => {
		const { text } = await seen(
			[
				{ said: "算法", spec: "算法" },
				{ said: "再资深一点", spec: null },
			],
			{ waiting: true },
		);
		assert.match(text, /再资深一点/);
		assert.match(text, /正在理解你的需求/);
		assert.doesNotMatch(text, /已添加|已移除|未变/);
	});

	test("没理解出来就记下是哪个环节出了问题，不装作还在进行，也不怪这段描述", async () => {
		const { text } = await seen(
			[
				{ said: "算法", spec: "算法" },
				{ said: "再资深一点", spec: null },
			],
			{ fault: "unreachable" },
		);
		assert.match(text, /AI 服务暂时连不上/);
		assert.doesNotMatch(text, /正在理解|没能理解/);
	});

	test("能重试的那一环在提示上给重试，没开启 AI 搜索时不给", async () => {
		const rounds = [{ said: "再资深一点", spec: null }];
		const retry = { onRetry: () => {} };
		const down = await seen(rounds, { fault: "unreachable", ...retry });
		assert.match(down.text, /AI 服务暂时连不上\s*重试/);
		const off = await seen(rounds, { fault: "unconfigured", ...retry });
		assert.match(off.text, /AI 搜索还没开通/);
		assert.doesNotMatch(off.text, /重试/);
	});

	test("直接改条件的一轮没有人说话，只记改了什么", async () => {
		const { text } = await seen([
			{ said: "算法，带团队", spec: "算法, 带团队" },
			{ said: null, spec: "算法" },
		]);
		assert.match(text, /你修改了搜索条件：移除 带团队/);
	});

	test("条件和上一轮一样的一轮如实说没变，不说成改了条件", async () => {
		const { text } = await seen([
			{ said: "算法，带团队", spec: "算法, 带团队" },
			{ said: null, spec: "算法, 带团队" },
		]);
		assert.match(text, /搜索条件未变/);
		assert.doesNotMatch(text, /你修改了搜索条件/);
	});
});

describe("第一轮", () => {
	test("说出按哪几条条件搜索", async () => {
		const { text } = await seen([{ said: "算法和后端", spec: "算法, 后端" }]);
		assert.match(text, /算法和后端/);
		assert.match(text, /已按以下条件搜索：\s*算法\s*后端/);
	});

	test("AI 说的那句话写在回应里", async () => {
		const { text } = await seen([
			{
				said: "北京的算法",
				spec: "算法",
				notes: { says: "人才库里没有工作地点，这条先没管。", choices: null },
			},
		]);
		assert.match(
			text,
			/已按以下条件搜索：\s*算法\s*人才库里没有工作地点，这条先没管。/,
		);
	});

	test("需求没有可搜索的条件时，对话给出 AI 的具体说明", async () => {
		const { text } = await seen([
			{
				said: "找在附近工作的人",
				spec: "",
				notes: { says: "人才库里没有工作地点。", choices: null },
			},
		]);
		assert.match(text, /这段需求还搜不了\s*人才库里没有工作地点。/);
	});
});

const ASKED: TurnNotes = {
	says: "简历里看不出潜力，要不要先看带过团队的？",
	choices: {
		current: "先不管这条",
		others: [
			{ label: "带过团队的优先", detail: "写过带团队的有两百多位" },
			{ label: "只看带过团队的" },
		],
	},
};

describe("AI 问的那一问", () => {
	test("最后一轮的问题可以选：现在用的那一项标当前、不能点，其余每句回答是一个按钮", async () => {
		const { html, text } = await seen([
			{ said: "算法，有潜力", spec: "算法", notes: ASKED },
		]);
		assert.match(text, /要不要先看带过团队的？/);
		assert.match(text, /1\s*先不管这条\s*当前/);
		assert.match(text, /2\s*带过团队的优先\s*写过带团队的有两百多位/);
		assert.match(text, /3\s*只看带过团队的/);
		for (const answer of ["带过团队的优先", "只看带过团队的"])
			assert.match(
				html,
				new RegExp(`<button[^>]*>(?:(?!</button>)[\\s\\S])*${answer}`),
			);
		assert.doesNotMatch(
			html,
			/<button[^>]*>(?:(?!<\/button>)[\s\S])*先不管这条/,
			"现在用的那一项已经生效，点它什么都不会发生",
		);
	});

	test("选第几项就是说哪句回答：编号和选项前的一样，第 1 项是现在这一种，不用再说", () => {
		const choices = ASKED.choices;
		assert.ok(choices);
		assert.equal(answerAt(choices, 1), null);
		assert.equal(answerAt(choices, 2), "带过团队的优先");
		assert.equal(answerAt(choices, 3), "只看带过团队的");
		assert.equal(answerAt(choices, 4), null);
		assert.equal(answerAt(choices, Number.NaN), null);
	});

	test("有了下一轮就收起来：下一轮说的正是其中一句回答，问话底下写出答的是哪一句", async () => {
		const { html, text } = await seen([
			{ said: "算法，有潜力", spec: "算法", notes: ASKED },
			{ said: "带过团队的优先", spec: "算法, +带团队" },
		]);
		assert.match(text, /要不要先看带过团队的？\s*带过团队的优先/);
		assert.doesNotMatch(text, /先不管这条|只看带过团队的|两百多位/);
		assert.doesNotMatch(html, /<button[^>]*class="ui-question-option"/);
	});

	test("接着说了别的话，或者直接改了条件：只留问话", async () => {
		for (const next of [
			{ said: "再加后端", spec: "算法, 后端" },
			{ said: null, spec: "算法, +带团队" },
		]) {
			const { html, text } = await seen([
				{ said: "算法，有潜力", spec: "算法", notes: ASKED },
				next,
			]);
			assert.match(text, /要不要先看带过团队的？/);
			assert.doesNotMatch(text, /带过团队的优先|先不管这条/);
			assert.doesNotMatch(html, /ui-question-answer"/);
		}
	});
});

describe("线程就是记录链", () => {
	const chain: Round[] = [
		{ said: "算法，有潜力", spec: "算法" },
		{ said: "再加后端", spec: "算法, 后端" },
	];

	test("别的轮次能查看当时的结果，正看着的最后一轮不是链接", async () => {
		const { html, text } = await seen(chain);
		assert.match(html, /href="\/s\/t0"/, "第一轮能点过去");
		assert.doesNotMatch(html, /href="\/s\/t1"/, "正看着的这一轮不是链接");
		assert.match(html, /aria-current="page"/);
		assert.doesNotMatch(text, /正在查看/, "看着最后一轮是默认的样子，不标");
	});

	test("回头看早先一轮：后面的轮次都还在，那一轮标出正在查看", async () => {
		const { html, text } = await seen(chain, { viewing: 0 });
		assert.match(text, /再加后端/, "后面那一轮没有被藏起来");
		assert.match(html, /href="\/s\/t1"/, "最后一轮能点回去");
		assert.doesNotMatch(html, /href="\/s\/t0"/);
		assert.match(text, /正在查看/);
	});

	test("回看直接修改条件的一轮，当前轮次标在这条编辑记录上", async () => {
		const { html, text } = await seen(
			[
				{ said: "算法", spec: "算法" },
				{ said: null, spec: "算法, 后端" },
				{ said: "再加搜索", spec: "算法, 后端, 搜索" },
			],
			{ viewing: 1 },
		);
		assert.equal(html.match(/<li\b[^>]*aria-current="page"/g)?.length, 1);
		assert.match(text, /你修改了搜索条件：添加 后端\s*正在查看/);
		assert.doesNotMatch(html, /href="\/s\/t1"/);
	});

	test("AI 搜索没开启就没有输入框", async () => {
		const with_ = await seen([{ said: "算法", spec: "算法" }]);
		const without = await seen([{ said: "算法", spec: "算法" }], {
			understanding: false,
		});
		assert.match(with_.html, /补充或修改需求/);
		assert.doesNotMatch(without.html, /补充或修改需求/);
	});
});

describe("检索人才库的过程", () => {
	const trace: TraceStep[] = [
		{
			at: 1,
			tool: "find",
			found: [
				{ phrases: 12, top: ["推荐算法", "推荐系统"] },
				{ phrases: 0, top: [] },
			],
		},
		{
			at: 1,
			tool: "discover",
			discovery: {
				kind: "names",
				subject: "公司",
				found: [{ query: "星河", values: ["星河科技"] }],
			},
		},
		{
			at: 2,
			tool: "discover",
			discovery: {
				kind: "names",
				subject: "学校",
				found: [{ query: "银河学院", values: [] }],
			},
		},
		{
			at: 3,
			tool: "discover",
			discovery: {
				kind: "values",
				subject: "学历",
				values: ["本科", "硕士"],
			},
		},
	];

	test("完成后收起，标题只说走了几步", async () => {
		const { text } = await seen([
			{ said: "推荐和后端", spec: "推荐算法, 后端", trace },
		]);
		assert.match(text, /检索人才库 4 步/);
		assert.doesNotMatch(text, /查找公司/, "每一步收在里面");
	});

	test("提交没通过的那一步：标题和结论里都没有内部用词，说法要改的那条不点名", async () => {
		const { text } = await seen([{ said: "推荐", spec: null }], {
			waiting: true,
			progress: {
				trace: [
					{
						at: 1,
						tool: "submit",
						issues: [
							{ kind: "wording", subject: null },
							{ kind: "unfound", subject: "量子炼金" },
						],
					},
				],
				startedAt: null,
			},
		});
		assert.match(text, /调整搜索条件\s*量子炼金/);
		assert.deepEqual(internalWordsIn(text), []);
	});

	test("进行中展开，每一步一行：动作、对象；结论收在这一步里面", async () => {
		const { text } = await seen([{ said: "推荐和后端", spec: null }], {
			waiting: true,
			progress: { trace, startedAt: null },
		});
		assert.match(text, /检索人才库 4 步/);
		assert.match(text, /查看人才库里的说法/);
		assert.doesNotMatch(text, /推荐\(算法/, "找的时候用的写法不上屏");
		assert.match(text, /查找公司\s*星河/);
		assert.match(text, /查找学校\s*银河学院/);
		assert.match(text, /查看学历/);
		assert.doesNotMatch(text, /人才库中/, "结论点开这一步才看得见");
		assert.doesNotMatch(text, /正在理解你的需求/, "有了步骤就不再说在理解");
	});

	test("一步的结论：人才库里有没有、包括哪些写法，不写全库人数", () => {
		assert.deepEqual(stepFindings(trace[0] as TraceStep), [
			"人才库中有推荐算法、推荐系统等 12 种说法",
		]);
		assert.deepEqual(stepFindings(trace[1] as TraceStep), [
			"人才库中有「星河」，包括星河科技",
		]);
		assert.deepEqual(stepFindings(trace[2] as TraceStep), [
			"人才库中没有「银河学院」",
		]);
		assert.deepEqual(stepFindings(trace[3] as TraceStep), ["本科、硕士"]);
	});

	test("只在原文、部门或公司名里写到时照实说，不说没有找到", () => {
		const said = (found: FoundTrace) =>
			stepFindings({ at: 0, tool: "find", found: [found] });
		assert.deepEqual(
			said({
				phrases: 0,
				top: [],
				descriptionMatched: true,
				placeMatched: true,
			}),
			["简历原文中也有相关表述", "部门或公司名中也有相关字样"],
		);
		assert.deepEqual(said({ phrases: 0, top: [] }), [
			"人才库中没有找到这样的说法",
		]);
	});

	test("没查成的说法照实说没查成，不说没有找到；几种都没查成只说一遍", () => {
		const failed: FoundTrace = { problem: true };
		// 旧轨迹里没查成的还带着一排 0
		const before = { phrases: 0, top: [], problem: true } as FoundTrace;
		const findings = stepFindings({
			at: 0,
			tool: "find",
			found: [failed, { phrases: 1, top: ["算法"] }, before],
		});
		assert.deepEqual(findings, [
			"有的说法没能查成，不代表人才库中没有",
			"人才库中有算法",
		]);
		assert.deepEqual(internalWordsIn(findings.join("")), []);
	});

	test("取值太分散与没有取值分开说", () => {
		const said = (values: string[], suppressed?: number) =>
			stepFindings({
				at: 0,
				tool: "discover",
				discovery: { kind: "values", subject: "公司档", values, suppressed },
			});
		assert.deepEqual(said([]), ["人才库中没有取值"]);
		assert.deepEqual(said([], 3), [
			"人才库中有记录，但写法太分散，每种只有一个人",
		]);
		assert.deepEqual(said(["知名公司"], 3), ["知名公司，另有写法各只有一个人"]);
		assert.deepEqual(said(["知名公司"]), ["知名公司"]);
	});

	test("有人写到、但名称不列出来时照样说有，不说没有", () => {
		assert.deepEqual(
			stepFindings({
				at: 0,
				tool: "discover",
				discovery: {
					kind: "names",
					subject: "公司",
					found: [{ query: "青崖", values: [], matched: true }],
				},
			}),
			["人才库中有「青崖」"],
		);
		assert.deepEqual(
			stepFindings({ at: 0, tool: "find", found: [{ phrases: 3, top: [] }] }),
			["人才库中有 3 种说法"],
		);
	});

	test("看人才库概况：只说有哪些记录、从什么时候起，不写人数", () => {
		const facts = stepFindings({
			at: 0,
			tool: "discover",
			discovery: {
				kind: "overview",
				streams: [{ label: "绩效", first: "2023-01-01" }],
			},
		});
		assert.deepEqual(facts, ["人才库中有绩效记录，2023-01-01 起"]);
	});

	test("提交没通过：说哪一条还要改、为什么，用 HR 读得懂的话", () => {
		const findings = stepFindings({
			at: 0,
			tool: "submit",
			issues: [
				{ kind: "form", subject: null },
				{ kind: "wording", subject: null },
				{ kind: "unrunnable", subject: "近三年两次 A" },
				{ kind: "unrunnable", subject: null },
				{ kind: "unfound", subject: "量子炼金" },
				{ kind: "tooBroad", subject: "做过开发" },
				{ kind: "tooBroad", subject: null },
			],
		});
		assert.deepEqual(findings, [
			"有的搜索条件没写完整",
			"有一条的说法要换成更直白的话",
			"「近三年两次 A」这样写搜不了",
			"合起来没能查成",
			"人才库中没有符合「量子炼金」的人",
			"「做过开发」找出的太多，名单出不来",
			"符合的人太多，名单出不来",
		]);
		assert.deepEqual(internalWordsIn(findings.join("")), []);
	});

	test("历史核验轨迹使用兜底展示", () => {
		assert.deepEqual(stepFindings(JSON.parse('{"tool":"judge","at":0}')), []);
	});
	describe("试搜", () => {
		const probed = (probe: Extract<TraceStep, { tool: "probe" }>["probe"]) =>
			stepFindings({ at: 0, tool: "probe", probe });
		const must = { mode: "must" as const };

		test("只说哪一条写不对、哪一条没有人；排除和 chip 上一样标出来", () => {
			assert.deepEqual(
				probed({
					conditions: [
						{ ...must, label: "做过推荐", people: 12 },
						{ ...must, label: "近三年两次 A", people: null },
						{ label: "做过销售", mode: "exclude", people: 0 },
						{ ...must, label: "量子炼金", people: 0 },
					],
					total: null,
				}),
				[
					"近三年两次 A：这样写搜不了",
					"人才库中没有符合「做过销售」的人",
					"人才库中没有符合「量子炼金」的人",
				],
			);
		});

		test("不写人数：搜到的人数和名单上的人数说的不是一回事，名单上的人数只在名单上说", () => {
			const conditions = [
				{ ...must, label: "做过推荐", people: 40 },
				{ ...must, label: "硕士及以上", people: 300 },
			];
			const lines = [
				probed({ conditions, total: 2 }),
				probed({ conditions, total: 12 }),
			];
			for (const found of lines)
				assert.deepEqual(found, ["每一项在人才库中都找得到"]);
			assert.deepEqual(internalWordsIn(lines.flat().join("")), []);
		});

		test("人太多列不出名单：照实说，不说成每一项都找得到就完了", () => {
			const lines = probed({
				conditions: [{ ...must, label: "本科及以上", people: 300 }],
				total: null,
				tooBroad: true,
			});
			assert.deepEqual(lines, ["每一项都找得到，合起来人太多，名单出不来"]);
			assert.deepEqual(internalWordsIn(lines.join("")), []);
		});

		test("合起来没查成：说没查成，不说成每一项都找得到", () => {
			const lines = probed({
				conditions: [{ ...must, label: "做过推荐", people: 40 }],
				total: null,
				failed: true,
			});
			assert.deepEqual(lines, ["合起来没能查成，不代表没有人符合"]);
			assert.deepEqual(internalWordsIn(lines.join("")), []);
		});

		test("既有零命中项又整体人太多时，两条原因一并给出", () => {
			const lines = probed({
				conditions: [
					{ ...must, label: "本科及以上", people: 300 },
					{ mode: "boost", label: "量子炼金", people: 0 },
				],
				total: null,
				tooBroad: true,
			});
			assert.deepEqual(lines, [
				"人才库中没有符合「量子炼金」的人",
				"合起来人太多，名单出不来",
			]);
			assert.deepEqual(internalWordsIn(lines.join("")), []);
		});

		test("每一项都找得到、确认完了合起来没有人：说出来，AI 接着改条件", () => {
			assert.deepEqual(
				probed({
					conditions: [
						{ ...must, label: "做过推荐", people: 40 },
						{ ...must, label: "硕士及以上", people: 300 },
					],
					total: 0,
				}),
				["每一项都找得到，合起来没有人符合"],
			);
		});
	});

	test("查看结果是一枚带名字的图标链接，不包任何动作", async () => {
		const { html } = await seen([
			{ said: "推荐和后端", spec: "推荐算法, 后端", trace },
			{ said: "再加带团队", spec: "推荐算法, 后端, 带团队" },
		]);
		assert.doesNotMatch(html, /<a[^>]*>(?:(?!<\/a>)[\s\S])*<button/);
		const link = /<a[^>]*href="\/s\/t0"[^>]*>/.exec(html);
		assert.match(link?.[0] ?? "", /aria-label="查看这次的结果"/);
	});
});
