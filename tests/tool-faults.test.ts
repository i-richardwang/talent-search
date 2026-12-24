import assert from "node:assert/strict";
import { after, afterEach, before, describe, mock, test } from "node:test";
import { Client } from "pg";
import { agentOn, drafted, openSearch, seed, setup, table } from "./fixture";

const teardown = await setup();
after(teardown);

const { understand } = await import("#/agents/search/understand");
const { companyFacts, streamFacts } = await import(
	"#/capabilities/search/discover"
);
const { vocabulary } = await import("#/capabilities/search/search");

/** 出现在任何一次请求里都算泄漏：人员编号、姓名、驱动报的原文、Drizzle 拼进异常里的 SQL 与参数。 */
const PEOPLE = ["SYN-FAULT-7301", "SYN-FAULT-7302", "SYN-FAULT-7303"];
const MARKER = "合成故障标记";
const LEAKS = [
	/SYN-FAULT/,
	/合成故障/,
	/Failed query/i,
	/params:/,
	/error-text/,
	/select distinct on|from person p|union all/i,
];

before(() =>
	seed(
		PEOPLE.map((personId, i) => ({
			personId,
			name: `${MARKER}${i}`,
			segments: [
				{
					months: 24,
					title: "推荐工程师",
					extracted: { skills: ["推荐系统"] },
				},
			],
		})),
	),
);
afterEach(() => mock.restoreAll());

/** 驱动层注入：取命中经历的那条查询以指定的数据库错误失败；它的参数里带着已圈定的人员编号。 */
function breakFacts(code: string) {
	const real = Client.prototype.query as (...args: unknown[]) => unknown;
	const bound: string[] = [];
	mock.method(
		Client.prototype,
		"query",
		function (this: Client, ...args: unknown[]) {
			const [query, params] = args as [string | { text: string }, unknown];
			const text = typeof query === "string" ? query : query.text;
			if (!/\) facts limit/.test(text)) return real.apply(this, args);
			bound.push(JSON.stringify(params));
			return Promise.reject(
				Object.assign(new Error(`${MARKER}：处理 ${PEOPLE.join()} 时失败`), {
					code,
				}),
			);
		},
	);
	return bound;
}

type Call = [tool: string, input: unknown];

/** 假模型按顺序逐轮调用工具，记下每一轮收到的完整请求体。 */
function modelCalling(rounds: Call[]) {
	const bodies: string[] = [];
	mock.method(globalThis, "fetch", async (_url: unknown, init: RequestInit) => {
		bodies.push(String(init.body));
		const [name, input] = rounds[bodies.length - 1] ?? rounds.at(-1) ?? [];
		return Response.json({
			id: "fake",
			created: 0,
			model: "fake",
			choices: [
				{
					index: 0,
					finish_reason: "tool_calls",
					message: {
						role: "assistant",
						content: null,
						tool_calls: [
							{
								id: `call-${bodies.length}`,
								type: "function",
								function: { name, arguments: JSON.stringify(input) },
							},
						],
					},
				},
			],
		});
	});
	return bodies;
}

// 必须项先圈定人，再带着他们的编号去取加分项的经历。
const conditions = drafted("推荐, +推荐系统");
const probing: Call = ["probe", { conditions }];
const submitting: Call = ["submit", table(conditions)];

async function understanding() {
	const root = await openSearch();
	const agent = await agentOn(root);
	const [vocab, streams, company] = await Promise.all([
		vocabulary("all"),
		streamFacts("all"),
		companyFacts("all"),
	]);
	return {
		agent,
		run: () =>
			understand(
				"做过推荐的人",
				{ vocab, streams, company, history: [] },
				agent,
			),
	};
}

function assertClean(bodies: readonly string[]) {
	for (const [i, body] of bodies.entries())
		for (const leak of LEAKS)
			assert.doesNotMatch(body, leak, `第 ${i + 1} 轮请求里有 ${leak}`);
}

const repliesIn = (body: string | undefined) =>
	(
		JSON.parse(body ?? '{"messages":[]}') as {
			messages: { role: string; content: string }[];
		}
	).messages
		.filter((m) => m.role === "tool")
		.map((m) => m.content)
		.join("\n");

describe("检索工具执行到一半数据库报错", () => {
	test("试跑与提交超时：模型只收到一句问题，不带 SQL、人员编号与驱动原文；提交也不算数", async () => {
		const { run } = await understanding();
		const bound = breakFacts("57014");
		const bodies = modelCalling([probing, submitting]);
		await assert.rejects(run(), /整份条件合起来没跑成.*57014/);
		assert.ok(bound.length >= 2, "试跑与提交都碰上了超时");
		for (const params of bound) assert.match(params, /SYN-FAULT-7301/);
		assert.match(
			repliesIn(bodies[1]),
			/"problem":"整份条件合起来没跑成.*超时了/,
		);
		assert.doesNotMatch(repliesIn(bodies[1]), /"total"/, "没查成就不报人数");
		assert.match(repliesIn(bodies[2]), /"passed":false.*原样再提交也不收/);
		assertClean(bodies);
	});

	test("超时的那次试跑记成没查成，不说成每一项都找得到", async () => {
		const { agent, run } = await understanding();
		breakFacts("57014");
		modelCalling([probing, submitting]);
		await assert.rejects(run());
		const [tried, submitted] = agent.steps;
		assert.ok(tried?.tool === "probe" && submitted?.tool === "submit");
		assert.deepEqual([tried.probe.total, tried.probe.failed], [null, true]);
		assert.deepEqual(submitted.issues, [{ kind: "unrunnable", subject: null }]);
	});

	for (const [tool, call] of [
		["试跑", probing],
		["提交", submitting],
	] as const)
		test(`${tool}时数据库自身出故障：不再请求模型，原始异常抛给调用方`, async () => {
			const { run } = await understanding();
			const bound = breakFacts("XX000");
			const bodies = modelCalling([call]);
			const error = await run().then(
				() => assert.fail("该抛出数据库的原始异常"),
				(e: Error & { cause?: { code?: string } }) => e,
			);
			assert.equal(error.cause?.code, "XX000");
			assert.match(error.message, /SYN-FAULT-7301/, "调用方拿到的是原样的异常");
			assert.equal(bound.length, 1);
			assert.equal(bodies.length, 1, "出错之后没有再发请求");
			assertClean(bodies);
		});
});
