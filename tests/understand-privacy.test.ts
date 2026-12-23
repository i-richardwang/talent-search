import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { UI_ORIGIN } from "#/kernel/audit";
import {
	exploreAndCapture,
	judged,
	OWNER,
	seed,
	seedStream,
	setup,
} from "./fixture";

const teardown = await setup();
after(teardown);

const { createTurn, loadThread } = await import(
	"#/capabilities/search/turn-store"
);
const { launchCompile } = await import("#/agents/search/runner");
const { withDeployment } = await import("#/platform/runtime/deployment");
const { pool } = await import("#/platform/db");

const SECRETS = {
	names: ["龙骧甲", "龙骧乙", "龙骧丙"],
	personIds: ["ZQ7301", "ZQ7302", "ZQ7303"],
};

before(async () => {
	await seed(
		SECRETS.names.map((name, i) => ({
			personId: SECRETS.personIds[i] as string,
			name,
			education: "硕士",
			segments: [
				{
					kind: "external" as const,
					months: 36,
					company: "星河科技",
					title: "首席观星官",
					extracted: { skills: ["推荐系统"] },
				},
			],
		})),
	);
	await seedStream({
		stream: "perf",
		kind: "rating",
		label: "绩效",
		period: "半年",
		scale: ["C", "B", "A"],
		records: SECRETS.personIds.map((personId) => ({
			personId,
			periodStart: "2025-01-01",
			periodEnd: "2025-06-30",
			value: "A",
		})),
	});
	await seedStream({
		stream: "hipo",
		kind: "status",
		label: "高潜",
		records: SECRETS.personIds.map((personId) => ({
			personId,
			periodStart: "2025-01-01",
			value: "高潜池",
		})),
	});
});

test("一次理解发给模型的请求体里没有姓名和工号", async () => {
	const capture = exploreAndCapture();
	let steps: string[] = [];
	try {
		const { turnId, compile } = await createTurn(
			OWNER,
			{
				kind: "sentence",
				text: "推荐系统, company:星河科技",
			},
			UI_ORIGIN,
		);
		assert.ok(compile);
		await launchCompile(compile);
		const turn = (await loadThread(OWNER, turnId))?.find(
			(t) => t.id === turnId,
		);
		assert.ok(turn?.spec, "理解完成，条件写进了记录");
		steps = (turn.trace ?? []).map((step) => step.tool);
		assert.ok(capture.bodies.every((body) => !body.includes("首席观星官")));
		// 三个人的经历合在一次请求里，共用的条件名与判据里写着其中两人的姓名与工号。
		const criterion = `和${SECRETS.names[0]}（${SECRETS.personIds[1]}）一样做过推荐系统`;
		await pool.query("update search_turn set spec=$2 where id=$1", [
			turnId,
			{
				conditions: [
					judged("reader", ["推荐系统"], criterion, {
						label: `像${SECRETS.names[2]}那样的人`,
					}),
				],
			},
		]);
		const { verifyTurn } = await import("#/agents/search/verify");
		const counts = await verifyTurn(OWNER, turnId, { mode: "frontier" });
		assert.equal(counts?.verified, 3);
	} finally {
		capture.stop();
	}
	const { bodies } = capture;
	assert.ok(bodies.length >= 2, "工具的回答跟着第二次请求发了出去");
	const answersIn = (body: string) =>
		(
			JSON.parse(body) as { messages: { role: string; content: string }[] }
		).messages.filter((m) => m.role === "tool");
	const answered = JSON.stringify(
		bodies.flatMap(answersIn).map((m) => m.content),
	);
	assert.match(answered, /硕士.{0,8}people.{0,4}3/, "一列的取值和人数发出去了");
	assert.match(answered, /绩效/, "记录流的概况发出去了");
	assert.match(answered, /推荐系统.{0,8}people.{0,4}3/, "捞到的说法发出去了");
	const reading = bodies
		.map(
			(body) =>
				JSON.parse(body) as {
					tools?: { function: { name: string } }[];
					messages: { role: string; content: string }[];
				},
		)
		.filter(
			(request) =>
				request.tools?.length === 1 &&
				request.tools[0]?.function.name === "assess",
		);
	assert.equal(reading.length, 1, "没有原文的经历三个人一起读");
	const read = reading[0]?.messages.find((m) => m.role === "user")?.content;
	const texts = [
		...(read ?? "").matchAll(
			/外部的经历，公司：星河科技\\n岗位：首席观星官\\n技能：推荐系统/g,
		),
	];
	assert.equal(texts.length, 3, read ?? "");
	assert.match(read ?? "", /一样做过推荐系统/);
	assert.doesNotMatch(answered, /首席观星官/, "经历的文字不进查询理解的对话");
	assert.deepEqual(steps.sort(), ["discover", "discover", "find", "probe"]);
	const prompt = bodies[0] ?? "";
	assert.match(prompt, /档从低到高 C、B、A/, "评级流写档");
	assert.match(prompt, /取值有 高潜池/, "状态流写取值");
	for (const body of bodies)
		for (const secret of [...SECRETS.names, ...SECRETS.personIds])
			assert.ok(!body.includes(secret), `请求体里出现了「${secret}」`);
});

test("接着说的一句话带着之前的对话：前面说过什么、条件怎么变的都在请求里", async () => {
	const first = await createTurn(
		OWNER,
		{ kind: "sentence", text: "推荐系统" },
		UI_ORIGIN,
	);
	assert.ok(first.compile);
	await launchCompile(first.compile);
	const capture = exploreAndCapture();
	try {
		const next = await createTurn(
			OWNER,
			{ kind: "sentence", text: "推荐系统, company:星河科技" },
			UI_ORIGIN,
			first.turnId,
		);
		assert.ok(next.compile);
		await launchCompile(next.compile);
	} finally {
		capture.stop();
	}
	const asked = (
		JSON.parse(capture.bodies[0] ?? "{}") as {
			messages: { role: string; content: string }[];
		}
	).messages.find((m) => m.role === "user")?.content;
	assert.match(
		asked ?? "",
		/之前的对话：\nHR：推荐系统\n你：按这些条件找：推荐系统。\n/,
	);
});

test("纯净寻才形态下理解流程同样不泄露姓名工号，且提示词只含内部在职目录", async () => {
	await withDeployment("search", async () => {
		const capture = exploreAndCapture();
		try {
			const { turnId, compile } = await createTurn(
				OWNER,
				{
					kind: "sentence",
					text: "推荐系统, company:星河科技",
				},
				UI_ORIGIN,
			);
			assert.ok(compile);
			await launchCompile(compile);
			const turn = (await loadThread(OWNER, turnId))?.find(
				(t) => t.id === turnId,
			);
			assert.ok(turn?.spec);
		} finally {
			capture.stop();
		}
		assert.ok(capture.bodies.length >= 2);
		const firstPrompt = (
			JSON.parse(capture.bodies[0] ?? "{}") as {
				messages: { role: string; content: string }[];
			}
		).messages.find((m) => m.role === "system")?.content;
		assert.ok(firstPrompt);
		const boundary =
			"本库仅包含在职员工档案与履历，不含外部候选人、联系记录或历史面试评价";
		assert.ok(firstPrompt.includes(boundary));
		assert.doesNotMatch(
			firstPrompt.replace(boundary, ""),
			/touch|interview|联系记录|历史面评/,
		);
		for (const body of capture.bodies)
			for (const secret of [...SECRETS.names, ...SECRETS.personIds])
				assert.ok(!body.includes(secret), `请求体里出现了「${secret}」`);
	});
});
