import assert from "node:assert/strict";
import { after, afterEach, test } from "node:test";
import { answerChat, answerCorpusStep, setup } from "./fixture";

const teardown = await setup();
after(teardown);
const { readDeriveInputs, receiveDeriveResults } = await import(
	"#/surfaces/http/derive-http"
);
const { runTask } = await import("#/agents/corpus/tasks");
const { deriveProgress } = await import("#/capabilities/corpus/tasks");
const { pool } = await import("#/platform/db");
const { profileConfigured } = await import("#/platform/ai/router");
const { listAudit } = await import("#/platform/audit/audit");
const fixtureModel = process.env.EXTRACT_MODEL;
const baseUrl = process.env.BETTER_AUTH_URL;
process.env.BETTER_AUTH_URL = "http://local";
after(() => {
	if (baseUrl === undefined) delete process.env.BETTER_AUTH_URL;
	else process.env.BETTER_AUTH_URL = baseUrl;
});
afterEach(() => {
	delete process.env.DERIVE_MODE;
	delete process.env.DERIVE_TOKEN;
	delete process.env.REVIEW_TOKEN;
	if (fixtureModel) process.env.EXTRACT_MODEL = fixtureModel;
});
const token = "synthetic-derive-token";
const headers = { authorization: `Bearer ${token}`, host: "local" };
const anonymous = { host: "local" };
type Input = {
	id: number;
	company: string;
	title: string;
	description: string;
};
type Batch = { inputs: Input[]; instructions: string; standard: string };
async function read(kind: string, extra = ""): Promise<Batch> {
	const res = await readDeriveInputs(
		new Request(`http://local/api/derive?kind=${kind}&limit=100${extra}`, {
			headers,
		}),
	);
	assert.equal(res.status, 200);
	return res.json();
}
async function submit(kind: string, standard: string, results: unknown[]) {
	const res = await receiveDeriveResults(
		new Request("http://local/api/derive", {
			method: "POST",
			headers,
			body: JSON.stringify({ kind, standard, results }),
		}),
		async () => {},
	);
	assert.equal(res.status, 200);
	const body = (await res.json()) as { results: { status: string }[] };
	return body.results.map((r) => r.status);
}
async function run(kind: "sync" | "derive") {
	const task = await runTask(kind, { trigger: "cli" });
	assert.ok(task);
	assert.equal(task.failure, null);
}
async function facts() {
	return (
		await pool.query(`select e.id,e.seq_inferred_l1,e.seq_inferred_l2,e.extract_applied,e.align_applied, ep.route,p.text,ep.engagement
	from experience e left join experience_phrase ep on ep.experience_id=e.id left join phrase p on p.id=ep.phrase_id
	order by e.id,ep.route,p.text`)
	).rows;
}
/** 经历退回未解析；forget 时连已有的结论一起清掉，否则同样的输入直接复用旧结论。 */
async function unparse({ forget = false } = {}) {
	if (forget)
		await pool.query(
			"delete from conclusion where kind in ('extract','align')",
		);
	await pool.query(
		"update experience set extract_applied=null, align_applied=null",
	);
}

test("外部服务提交结果后由解析任务写入，与内置模型生成相同的经历和检索证据", async () => {
	const model = process.env.EXTRACT_MODEL;
	assert.ok(model);
	delete process.env.EXTRACT_MODEL;
	assert.equal(profileConfigured("extract"), false);
	const url = "http://local/api/derive?kind=extract";
	const get = (init: Record<string, string>, target = url) =>
		readDeriveInputs(new Request(target, { headers: init }));
	assert.equal((await get(anonymous)).status, 404);
	process.env.DERIVE_MODE = "external";
	process.env.DERIVE_TOKEN = token;
	process.env.REVIEW_TOKEN = token;
	assert.equal((await get(headers)).status, 404);
	delete process.env.REVIEW_TOKEN;
	const refused = await get(anonymous);
	assert.equal(refused.status, 401);
	assert.equal(refused.headers.get("cache-control"), "no-store");
	assert.equal(
		(await get({ ...headers, authorization: `Bearer ${token}x` })).status,
		401,
	);
	assert.equal(
		(await get({ ...headers, host: "other.invalid" })).status,
		403,
		"Host 不符的请求带着对的凭据也不放行",
	);
	assert.equal(
		(await get({ ...headers, origin: "http://other.invalid" })).status,
		403,
	);
	assert.equal((await get(headers, `${url}&part=2&parts=2`)).status, 400);
	await run("sync");
	const allowed = await get({ ...headers, authorization: `bearer  ${token}` });
	assert.equal(allowed.status, 200, "Bearer 不分大小写，中间可以多个空白");
	assert.equal(allowed.headers.get("cache-control"), "no-store");
	const oversized = await receiveDeriveResults(
		new Request("http://local/api/derive", {
			method: "POST",
			headers,
			body: "x".repeat(512 * 1024 + 1),
		}),
		async () => {},
	);
	assert.equal(oversized.status, 413);
	const tool = "Example Cloud Toolkit";
	await pool.query(
		`update experience set description=$1 where id=(
			select min(id) from experience where kind='external' and not unemployed and description<>'')`,
		[`使用 ${tool} 发布测试服务。`],
	);
	await unparse();
	await run("derive");
	const progress = await deriveProgress();
	assert.ok(progress.done > 0 && progress.done < progress.total);
	assert.ok((progress.externalPending ?? 0) > 0);
	const extract = await read("extract");
	const align = await read("align");
	assert.ok(
		extract.inputs.length > 0 && align.inputs.length >= extract.inputs.length,
	);
	assert.ok(
		extract.inputs.every(
			(r) =>
				r.description &&
				Object.keys(r).sort().join() === "company,description,id,title",
		),
	);
	assert.ok(
		(await listAudit("", 1, "access")).rows.some(
			(r) => r.action === "derive-read" && r.people > 0,
		),
	);
	const parts = [
		...(await read("align", "&part=0&parts=2")).inputs,
		...(await read("align", "&part=1&parts=2")).inputs,
	];
	assert.deepEqual(
		parts.map((r) => r.id).sort(),
		align.inputs.map((r) => r.id).sort(),
	);
	const expected = {
		items: [
			{ text: "合成能力", depth: "主导" },
			{ text: tool, depth: "做过" },
		],
	};
	const first = extract.inputs[0] as Input;
	assert.deepEqual(
		await submit("extract", extract.standard, [
			{
				id: first.id,
				result: { items: [{ text: "bad\u0000text", depth: "做过" }] },
			},
			{ id: first.id, result: { items: [{ text: "\ud800", depth: "做过" }] } },
			{ id: first.id },
			{ id: first.id, result: expected, unable: true },
		]),
		["invalid", "invalid", "invalid", "invalid"],
	);
	const item = { id: first.id, result: expected };
	assert.deepEqual(
		await submit("extract", extract.standard, [
			{ id: first.id, result: {} },
			item,
			item,
			{ ...item, result: { items: [] } },
		]),
		["invalid", "accepted", "accepted", "conflict"],
	);
	await submit(
		"extract",
		extract.standard,
		extract.inputs.map((r) => ({ id: r.id, result: expected })),
	);
	const id = align.inputs[0]?.id;
	assert.deepEqual(
		await submit("align", align.standard, [
			{ id, result: { seq: "不在列表" } },
		]),
		["invalid"],
	);
	assert.deepEqual(
		await submit("align", "0".repeat(64), [{ id, result: { seq: "" } }]),
		["expired"],
	);
	assert.deepEqual(
		await Promise.all([
			submit("align", align.standard, [{ id, result: { seq: "" } }]),
			submit("align", align.standard, [{ id, result: { seq: "" } }]),
		]),
		[["accepted"], ["accepted"]],
	);
	await submit(
		"align",
		align.standard,
		align.inputs.map((r) => ({ id: r.id, result: { seq: "" } })),
	);
	assert.ok((await deriveProgress()).done < (await deriveProgress()).total);
	await run("derive");
	const complete = await deriveProgress();
	assert.equal(complete.done, complete.total);
	assert.equal(complete.extractDone, complete.total);
	assert.equal(complete.alignDone, complete.total);
	const external = await facts();
	assert.equal(
		external.filter(
			(row) =>
				row.route === "skill" && row.text === tool && row.engagement === "做过",
		).length,
		1,
	);
	// 外部交回的结论和内置模型的结论是同一张表：换成内置模型后同样的输入不再问模型。
	await unparse();
	process.env.EXTRACT_MODEL = model;
	process.env.DERIVE_MODE = "model";
	await run("derive");
	assert.deepEqual(await facts(), external);
	await unparse({ forget: true });
	const toolsSeen = new Set<string>();
	const restore = answerChat((system, _prompt, request) => {
		assert.equal(request.tool_choice, "required");
		for (const tool of request.tools as { function: { name: string } }[])
			toolsSeen.add(tool.function.name);
		return system.includes("HR 整理") ? expected : { seq: "" };
	});
	try {
		await run("derive");
	} finally {
		restore();
	}
	assert.deepEqual(await facts(), external);
	assert.deepEqual([...toolsSeen].sort(), ["submit_align", "submit_extract"]);
	await unparse();
	process.env.DERIVE_MODE = "external";
	await run("derive");
	assert.equal((await read("extract")).inputs.length, 0);
	assert.deepEqual(await facts(), external);
});

test("序列树变化后旧的对齐结果过期，变化前交的只记在旧版名下；抽取标准仍然有效，无法判断也能结束这一轮", async () => {
	process.env.DERIVE_MODE = "external";
	process.env.DERIVE_TOKEN = token;
	await run("sync");
	await unparse({ forget: true });
	await run("derive");
	const old = await read("align");
	const extract = await read("extract");
	const [early, late] = old.inputs;
	assert.ok(early && late);
	assert.deepEqual(
		await submit("align", old.standard, [{ id: early.id, unable: true }]),
		["accepted"],
	);
	await pool.query(
		"insert into sequence_catalog values ('合成类别','合成新序列')",
	);
	assert.deepEqual(
		await submit("align", old.standard, [{ id: late.id, unable: true }]),
		["expired"],
	);
	await submit(
		"extract",
		extract.standard,
		extract.inputs.map((r) => ({ id: r.id, result: { items: [] } })),
	);
	await run("derive");
	const current = await read("align");
	assert.notEqual(current.standard, old.standard);
	assert.ok(
		current.inputs.some((r) => r.id === early.id),
		"旧目录下交的答案不算在新目录名下，这一项要重新问",
	);
	assert.equal((await read("extract")).inputs.length, 0);
	await submit(
		"align",
		current.standard,
		current.inputs.map((r) => ({ id: r.id, unable: true })),
	);
	await run("derive");
	const state = await deriveProgress();
	assert.equal(state.done, state.total);
	assert.ok((await facts()).some((r) => r.align_applied.endsWith("!")));
});

test("领题时的那段经历被同步删掉后旧编号过期，同样的文字换个编号继续交，之后再来的同文经历不用再问", async () => {
	process.env.DERIVE_MODE = "external";
	process.env.DERIVE_TOKEN = token;
	await run("sync");
	await unparse({ forget: true });
	await run("derive");
	const group = await read("extract");
	const entry = group.inputs[0] as Input;
	const clone = (from: number, shift: number) =>
		pool.query<{ id: number }>(
			`insert into experience (source_id,person_id,kind,unemployed,start_date,end_date,title,description,company,months)
			select source_id,person_id,kind,false,start_date-$2::int,end_date,title,description,company,months from experience where id=$1
			returning id`,
			[from, shift],
		);
	const {
		rows: [moved],
	} = await clone(entry.id, 1);
	assert.ok(moved);
	await pool.query("delete from experience where id=$1", [entry.id]);
	const answer = (id: number) => ({ id, result: { items: [] } });
	assert.deepEqual(
		await submit("extract", group.standard, [answer(entry.id)]),
		["expired"],
	);
	await run("derive");
	assert.ok((await read("extract")).inputs.some((r) => r.id === moved.id));
	assert.deepEqual(
		await submit("extract", group.standard, [answer(moved.id)]),
		["accepted"],
	);
	const {
		rows: [later],
	} = await clone(moved.id, 1);
	assert.ok(later);
	assert.ok(
		!(await read("extract")).inputs.some(
			(r) => r.id === moved.id || r.id === later.id,
		),
	);
	await run("derive");
	const { rows } = await pool.query<{ applied: string }>(
		"select extract_applied as applied from experience where id=any($1::int[])",
		[[moved.id, later.id]],
	);
	assert.deepEqual(
		rows.map((row) => row.applied),
		[group.standard, group.standard],
	);
	assert.deepEqual(
		await submit("extract", group.standard, [answer(moved.id)]),
		["accepted"],
	);
});

test("并发批次以相反顺序提交不同结果，每项只保存第一份", async () => {
	process.env.DERIVE_MODE = "external";
	process.env.DERIVE_TOKEN = token;
	await run("sync");
	await unparse({ forget: true });
	await run("derive");
	const align = await read("align");
	const remaining = align.inputs.slice(0, 2);
	assert.equal(remaining.length, 2);
	const racing = await Promise.all([
		submit(
			"align",
			align.standard,
			remaining.map(({ id }) => ({ id, result: { seq: "" } })),
		),
		submit(
			"align",
			align.standard,
			remaining.toReversed().map(({ id }) => ({ id, unable: true })),
		),
	]);
	assert.deepEqual(racing.map((statuses) => statuses.join(",")).sort(), [
		"accepted,accepted",
		"conflict,conflict",
	]);
});

test("内置模型答过的输入，改成外部解析后不再发出去", async () => {
	process.env.DERIVE_MODE = "external";
	process.env.DERIVE_TOKEN = token;
	await run("sync");
	await unparse({ forget: true });
	const source = await pool.query<{ id: number }>(
		"select id from experience where kind='external' and not unemployed order by id limit 1",
	);
	const row = source.rows[0];
	assert.ok(row);
	const description = "合成用例积累的指标分析经历。";
	await pool.query("update experience set description=$1 where id=$2", [
		description,
		row.id,
	]);
	const restore = answerChat((system) =>
		system.includes("HR 整理")
			? {
					items: [{ text: "指标分析", depth: "做过" }],
				}
			: { seq: "" },
	);
	process.env.DERIVE_MODE = "model";
	try {
		await run("derive");
	} finally {
		restore();
	}
	await unparse();
	process.env.DERIVE_MODE = "external";
	await run("derive");
	assert.ok(
		!(await read("extract")).inputs.some(
			(input) => input.description === description,
		),
	);
	const saved = await pool.query<{ output: { items: { text: string }[] } }>(
		`select c.output from conclusion c join experience e on e.derive_input_key = c.input_key
		 where c.kind = 'extract' and e.id = $1`,
		[row.id],
	);
	assert.deepEqual(
		saved.rows.map((one) => one.output.items[0]?.text),
		["指标分析"],
	);
});

test("交给外部服务和内置模型的经历原文都先遮掉本人的姓名、工号、人员编号与联系方式", async () => {
	process.env.DERIVE_MODE = "external";
	process.env.DERIVE_TOKEN = token;
	await run("sync");
	await unparse({ forget: true });
	const {
		rows: [who],
	} = await pool.query<{
		id: number;
		person_id: string;
		name: string;
		emp_id: string;
	}>(
		`select e.id,e.person_id,p.name,m.emp_id from experience e
		join profile_source p on p.id=e.source_id join employment m on m.person_id=e.person_id
		where e.kind='external' and not e.unemployed order by e.id limit 1`,
	);
	assert.ok(who);
	const marker = "身份遮蔽用例";
	await pool.query(
		`update experience set title=$2, company=$3, description=$4 where id=$1`,
		[
			who.id,
			`${who.name}的岗位`,
			`${who.emp_id} 所在机构`,
			`${marker}：${who.name}（${who.emp_id}，${who.person_id}）2020-2023 负责指标分析，leak@example.invalid`,
		],
	);
	await run("derive");
	const leaked = new RegExp(
		[who.name, who.emp_id, who.person_id, "example\\.invalid"].join("|"),
	);
	const external = (await read("extract")).inputs.find((input) =>
		input.description.includes(marker),
	);
	assert.ok(external);
	assert.doesNotMatch(JSON.stringify(external), leaked);
	assert.equal(external.title, "***的岗位");
	assert.equal(external.company, "*** 所在机构");
	assert.match(external.description, /2020-2023 负责指标分析/);

	const sent: string[] = [];
	const restoreStep = answerCorpusStep((turn) => {
		sent.push(turn.prompt);
		return undefined;
	});
	const restoreChat = answerChat((system) =>
		system.includes("HR 整理")
			? { items: [{ text: "指标分析", depth: "做过" }] }
			: { seq: "" },
	);
	process.env.DERIVE_MODE = "model";
	try {
		await run("derive");
	} finally {
		restoreStep();
		restoreChat();
	}
	const builtin = sent.filter((inputs) => inputs.includes(marker));
	assert.ok(builtin.length > 0);
	for (const inputs of builtin) assert.doesNotMatch(inputs, leaked);
	const { rows: kept } = await pool.query<{ description: string }>(
		"select description from experience where id=$1",
		[who.id],
	);
	assert.match(kept[0]?.description ?? "", leaked);
});
