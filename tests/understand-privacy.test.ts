import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { UI_ORIGIN } from "#/kernel/audit";
import type { NameFinding, PatternFinding } from "#/kernel/search/trace";
import {
	agentOn,
	exploreAndCapture,
	judged,
	OWNER,
	openSearch,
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

test("只有一个人写过的岗位、公司与部门名只计人数，名称不进查询理解的任何请求", async () => {
	const PERSONAL = { name: "龙骧丁", personId: "ZQ7304" };
	const own = `${PERSONAL.name}${PERSONAL.personId}`;
	const segments = (tag: string) => [
		{
			kind: "external" as const,
			months: 12,
			title: `${tag}青崖顾问`,
			company: `${tag}青崖工作室`,
		},
		{ months: 12, title: "专员", department: `${tag}青崖小组` },
	];
	await seed([
		{ ...PERSONAL, segments: segments(own) },
		...["ZQ7305", "ZQ7306"].map((personId, i) => ({
			personId,
			name: `龙骧共${i}`,
			segments: segments("公用"),
		})),
	]);
	const names = (column: string) =>
		["discover", { relation: "experience", column, match: ["青崖"] }] as const;
	const { call, steps } = await agentOn(await openSearch());
	const [found] = await call<PatternFinding[]>("find", { patterns: ["青崖"] });
	assert.deepEqual(found, {
		pattern: "青崖",
		phrases: 2,
		people: 3,
		descriptionPeople: 0,
		placePeople: 3,
		top: [{ name: "公用青崖顾问", people: 2 }],
	});
	for (const [column, value] of [
		["company", "公用青崖工作室"],
		["department", "公用青崖小组"],
	] as const) {
		const seen = await call<{ found: NameFinding[] }>(...names(column));
		assert.deepEqual(seen.found, [
			{ query: "青崖", people: 3, values: [{ name: value, people: 2 }] },
		]);
	}
	const [mine] = (
		await call<{ found: NameFinding[] }>("discover", {
			relation: "experience",
			column: "company",
			match: [PERSONAL.name],
		})
	).found;
	assert.deepEqual([mine?.people, mine?.values], [1, []]);
	const last = steps.at(-1);
	assert.ok(last?.tool === "discover" && last.discovery.kind === "names");
	assert.equal(last.discovery.found[0]?.matched, true, "有人写到，只是不列");
	assert.ok(!JSON.stringify(steps).includes(own));

	const capture = exploreAndCapture([
		[...names("company")],
		[...names("department")],
		["find", { patterns: ["青崖"] }],
	]);
	try {
		const { turnId, compile } = await createTurn(
			OWNER,
			{ kind: "sentence", text: "青崖顾问" },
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
	const sent = capture.bodies.join("\n");
	for (const shared of ["公用青崖顾问", "公用青崖工作室", "公用青崖小组"])
		assert.ok(sent.includes(shared), `大家都写的「${shared}」照样列出`);
	for (const secret of [own, PERSONAL.name, PERSONAL.personId])
		assert.ok(!sent.includes(secret), `请求体里出现了「${secret}」`);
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

test("只有一人写过的自由填写目录取值不进入首轮提示词与 discover，两人共有的正常列出", async () => {
	const PERSONAL = { name: "龙骧戊", personId: "ZQ7307" };
	const own = `${PERSONAL.name}${PERSONAL.personId}`;
	await seed([
		{
			...PERSONAL,
			education: "本科",
			recruitment: `${own}内推`,
			schoolTier: `${own}特有档`,
			segments: [
				{
					kind: "external",
					months: 12,
					company: "星河科技",
					title: "架构师",
					companyTag: `${own}标签`,
				},
			],
		},
		...["ZQ7308", "ZQ7309"].map((personId, i) => ({
			personId,
			name: `龙骧共有${i}`,
			education: "本科",
			recruitment: "公用内推渠道",
			schoolTier: "公用学校档",
			segments: [
				{
					kind: "external" as const,
					months: 12,
					company: "星河科技",
					title: "架构师",
					companyTag: "公用公司档",
				},
			],
		})),
	]);
	await pool.query(
		`update experience set company_meta = jsonb_set(coalesce(company_meta, '{}'::jsonb), '{nature}', to_jsonb($2::text))
		 where person_id = $1`,
		[PERSONAL.personId, `${own}性质`],
	);
	await pool.query(
		`update experience set company_meta = jsonb_set(coalesce(company_meta, '{}'::jsonb), '{nature}', '"公用性质"'::jsonb)
		 where person_id in ('ZQ7308', 'ZQ7309')`,
	);
	await pool.query(
		`insert into employee_record (person_id, stream, period_start, value) values
		 ($1, 'hipo', '2025-02-01', $2),
		 ('ZQ7308', 'hipo', '2025-02-01', '公用状态'),
		 ('ZQ7309', 'hipo', '2025-02-01', '公用状态')`,
		[PERSONAL.personId, `${own}状态`],
	);
	// 即使历史脏数据在评级流里绕过写入校验落了档外文字，valuesOf 经 scale 核验后也不会放进 blind。
	await pool.query(
		`insert into employee_record (person_id, stream, period_start, period_end, value)
		 values ($1, 'perf', '2025-07-01', '2025-12-31', $2)`,
		[PERSONAL.personId, `${own}异常档`],
	);

	const { discover } = await import("#/capabilities/search/discover");
	for (const [relation, column, shared, stream] of [
		["person", "recruitment", "公用内推渠道", undefined],
		["person", "school_tier", "公用学校档", undefined],
		["education", "school_tier", "公用学校档", undefined],
		["experience", "company_tag", "公用公司档", undefined],
		["experience", "company_nature", "公用性质", undefined],
		["status", "value", "公用状态", "hipo"],
		["rating", "value", "A", "perf"],
	] as const) {
		const res = await discover("all", { relation, column, stream });
		assert.equal(res.kind, "values", `${relation}.${column}`);
		if (res.kind !== "values") continue;
		const names = res.values.map((v) => v.name);
		assert.ok(names.includes(shared), `${relation}.${column} 应列出共有取值`);
		assert.ok(
			!names.some((n) => n.includes(own)),
			`${relation}.${column} 泄露了单人取值：${names.join("、")}`,
		);
		// 档外文字不是取值，不计数；其余各列说得出还有没列出来的
		assert.equal(res.suppressed > 0, relation !== "rating", column);
	}

	const capture = exploreAndCapture();
	try {
		const { turnId, compile } = await createTurn(
			OWNER,
			{ kind: "sentence", text: "推荐系统" },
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
	const first = capture.bodies[0] ?? "";
	for (const shared of [
		"公用内推渠道",
		"公用学校档",
		"公用公司档",
		"公用性质",
		"公用状态",
	])
		assert.ok(first.includes(shared), `首轮提示词应含共有取值「${shared}」`);
	for (const column of ["person.recruitment", "experience.company_nature"])
		assert.match(
			first,
			new RegExp(`${column}：[^\\\\]*另有 \\d+ 种取值各只有一个人`),
		);
	assert.match(
		first,
		/experience\.company_circles：（人才库里没有取值）/,
		"没有取值与没列出来分开说",
	);
	for (const body of capture.bodies)
		for (const secret of [own, PERSONAL.name, PERSONAL.personId])
			assert.ok(!body.includes(secret), `首轮请求体泄露了「${secret}」`);
});
