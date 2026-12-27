import assert from "node:assert/strict";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { drizzle } from "drizzle-orm/node-postgres";
import type { Resume } from "#/kernel/resume";
import { TRUE } from "#/kernel/search/predicate";
import type { SearchSpec } from "#/kernel/search/query";
import { RESULT_MAX } from "#/kernel/search/weights";
import { type ProfileRange, PUBLIC_RANGE } from "#/kernel/visibility";
import { claim } from "./conditions";
import {
	account,
	answerChat,
	answerResume,
	ORG,
	OWNER,
	openSearch,
	seed,
	setup,
} from "./fixture";
import { listing } from "./listing";
import { pdf } from "./synthetic-pdf";

const stop = await setup();
const dir = await mkdtemp(join(tmpdir(), "talent-pdf-"));
process.env.TALENT_FILES_DIR = dir;
after(async () => {
	await stop();
	await rm(dir, { recursive: true, force: true });
});
const { written } = await import("./written");
const { pool } = await import("#/platform/db");
const { search } = listing(await import("#/capabilities/search/search"));
const { withReadSnapshot } = await import("#/platform/db/snapshot");
const api = await import("#/capabilities/pool/talent-import");
const { resumeParser } = await import("#/agents/ingestion/resume-parser");
const { touchesFor } = await import("#/capabilities/pool/person-touches");
const { candidateBoard, candidateTodos } = await import(
	"#/capabilities/pool/candidates"
);
const { addTouch, changeList, changeTouch, removeSource } = await import(
	"./seed-helpers"
);
const touchStore = { touchesFor, addTouch, changeTouch };
const originals = await import("#/capabilities/pool/resume-files");
const { runTask } = await import("#/agents/corpus/tasks");
const { files } = await import("#/platform/storage/files");
const { runCommand } = await import("#/capabilities/executor");
const { actorOf } = await import("#/platform/auth/access");
const { withDeployment } = await import("#/platform/runtime/deployment");
const { resolveDeployment } = await import("#/kernel/modules");
const ownerActor = actorOf(
	{
		id: OWNER,
		name: "合成账号",
		username: "synthetic.owner",
		role: null,
		poolAccess: "operate",
	},
	{ kind: "session" },
);

const visibleSources = (user: string, person: string) =>
	withReadSnapshot({ account: user }, (c) =>
		originals.sourcesFor(drizzle(c), person),
	);
const visibleTouches = (user: string, person: string) =>
	withReadSnapshot({ account: user }, (c) =>
		touchStore.touchesFor(drizzle(c), person),
	);

const draft: Resume = {
	name: "合成简历甲",
	school: "合成学校",
	education: "本科",
	contacts: {
		email: "test@example.invalid",
		phone: "15500000001",
		wechat: "wx_sample_01",
	},
	experiences: [
		{
			company: "合成云服务",
			title: "平台工程师",
			start: "2020-03",
			end: "至今",
			description:
				"建设星图平台。微信号：wx_sample_01；电话 15500000001；test@example.invalid",
		},
	],
};
const state = async (id: string) =>
	(await pool.query("select * from resume_import where id=$1", [id])).rows[0];
async function ingest(
	token: string,
	data: Resume,
	range: ProfileRange = PUBLIC_RANGE,
	actor = OWNER,
) {
	answerResume(data);
	const id = await api.uploadResume(actor, range, "合成.pdf", pdf(token));
	await api.processNextResume(resumeParser);
	return state(id);
}
test("离线解析在逐页读取与渲染前检查中断信号", async () => {
	const { parseResume } = await import("#/agents/ingestion/resume-parser");
	const rendered: number[] = [];
	const read: number[] = [];
	const controller = new AbortController();
	const stubPdf = {
		pageCount: 3,
		readPageText: async (page: number) => {
			read.push(page);
			if (page === 1) controller.abort();
			return "synthetic";
		},
		renderPagePng: async (page: number) => {
			rendered.push(page);
			return Buffer.from([1]);
		},
		close: async () => {},
	};
	await assert.rejects(
		parseResume(stubPdf, "2025-04-07", AbortSignal.abort()),
		/abort/i,
	);
	assert.deepEqual(read, []);
	assert.deepEqual(rendered, []);
	await assert.rejects(
		parseResume(stubPdf, "2025-04-07", controller.signal),
		/abort/i,
	);
	assert.deepEqual(read, [1]);
	assert.deepEqual(rendered, []);
});

test("离线解析按固定流程读全每一页：图像走标准 user 消息，不合格的草稿打回修正一次", async () => {
	const { openResumePdf } = await import("#/capabilities/ingestion/pdf");
	const { parseResume } = await import("#/agents/ingestion/resume-parser");
	const { REVIEW_REASON } = await import("#/kernel/resume");
	async function parsed(bytes: Uint8Array) {
		const document = await openResumePdf(bytes);
		const trace = answerResume(draft);
		try {
			const out = await parseResume(
				document,
				"2025-04-07",
				new AbortController().signal,
			);
			const pngs = [];
			for (let page = 1; page <= document.pageCount; page++)
				pngs.push(
					`data:image/png;base64,${Buffer.from(await document.renderPagePng(page)).toString("base64")}`,
				);
			return { out, trace, pngs };
		} finally {
			await document.close();
		}
	}
	const pageTexts = (texts: string[]) =>
		texts.filter((t) => t.startsWith("简历第 "));

	// 页数不多：有没有文字层都带图像，一次请求读完；先交的不合格草稿被打回后带着原图重交。
	for (const imageOnly of [false, true]) {
		const { out, trace, pngs } = await parsed(pdf("Synthetic text", imageOnly));
		assert.equal(out.name, draft.name);
		assert.equal(out.reviewReason, undefined);
		assert.deepEqual(trace.tools, ["submit_resume", "submit_resume"]);
		assert.deepEqual(
			trace.calls.map((c) => c.corrected),
			[false, true],
		);
		for (const call of trace.calls) {
			assert.deepEqual(call.images, pngs);
			assert.deepEqual(pageTexts(call.texts), [
				`简历第 1 页文字：\n${imageOnly ? "" : "Synthetic text"}`,
			]);
		}
	}
	const two = await parsed(pdf(["synthetic first", "synthetic second"]));
	assert.equal(two.trace.calls.length, 2);
	assert.deepEqual(pageTexts(two.trace.calls[0]?.texts ?? []), [
		"简历第 1 页文字：\nsynthetic first",
		"简历第 2 页文字：\nsynthetic second",
	]);
	assert.deepEqual(two.trace.calls[0]?.images, two.pngs);

	// 页数多：文字层够用的页只给文字，文字稀少的页连图像一起给，仍是一次请求。
	// 合成 PDF 每页只有一行，用窄字符才放得下足够多的字。
	const dense = "i".repeat(150);
	const long = await parsed(
		pdf(Array.from({ length: 8 }, (_, i) => (i === 2 ? "scan" : dense))),
	);
	assert.equal(long.trace.calls.length, 2);
	assert.equal(pageTexts(long.trace.calls[0]?.texts ?? []).length, 8);
	assert.deepEqual(long.trace.calls[0]?.images, [long.pngs[2]]);
	assert.equal(long.out.reviewReason, undefined);

	// 整本扫描件超过单次图像上限：按页序分两段各读各的，合并时去掉重复的经历并交人核对。
	const scanned = await parsed(pdf(Array(8).fill(""), true));
	assert.deepEqual(
		scanned.trace.calls.map((c) => [c.images.length, c.corrected]),
		[
			[6, false],
			[6, true],
			[2, false],
			[2, true],
		],
	);
	assert.deepEqual(scanned.trace.calls[1]?.images, scanned.pngs.slice(0, 6));
	assert.deepEqual(scanned.trace.calls[3]?.images, scanned.pngs.slice(6));
	assert.match(scanned.trace.calls[2]?.texts[0] ?? "", /第 7–8 页/);
	assert.equal(scanned.out.experiences.length, draft.experiences.length);
	assert.equal(scanned.out.reviewReason, REVIEW_REASON.long);
});
test("日期保留原始粒度、未知日期和未来起始日需核对", async () => {
	const { periods, sanitized } = await import("#/kernel/resume");
	const [job] = draft.experiences;
	assert.ok(job);
	const result = periods(
		{ ...draft, experiences: [{ ...job, start: "2023", end: "2024-02" }] },
		"2024-03-12",
	)[0];
	assert.deepEqual(
		[result?.start, result?.startDate, result?.endDate],
		["2023", "2023-01-01", "2024-02-29"],
	);
	for (const [start, end] of [
		["2025", "至今"],
		["2024-02-30", "至今"],
		["2024-02", "2022"],
		["", "至今"],
	] as const)
		assert.throws(() =>
			periods(
				{ ...draft, experiences: [{ ...job, start, end }] },
				"2024-03-12",
			),
		);
	for (const [start, end] of [
		["2024-02-30", ""],
		["", "2024-02-30"],
	] as const) {
		assert.throws(
			() =>
				periods(
					{
						...draft,
						experiences: [
							{ ...job, start: "" },
							{ ...job, start, end },
						],
					},
					"2024-03-12",
					"draft",
				),
			/第 2 段：日期不存在/,
		);
	}

	const clean = sanitized({
		...draft,
		experiences: [
			{
				...job,
				title: "工程师 15500000001",
				description:
					"研发平台。WeChat: hidden_handle；contact@example.invalid；+1 (415) 555-0123",
			},
		],
	}).experiences[0];
	assert.ok(clean);
	assert.match(clean.description, /研发平台/);
	assert.doesNotMatch(
		clean.title + clean.description,
		/15500000001|hidden_handle|@|555/,
	);
});
test("脱敏保留通信产品和客服职责，剥离未登记的联系信息", async () => {
	const { sanitized } = await import("#/kernel/resume");
	const description =
		"微信支付对账，维护电子邮箱系统；电话客服培训。微信 wx_hidden42，训练排班模型。微信号wxid_private123；电子邮箱：hidden@example.invalid";
	const [job] = sanitized({
		...draft,
		contacts: { ...draft.contacts, wechat: "wx_hidden42" },
		experiences: [
			{
				company: "微信支付服务",
				title: "电话客服主管",
				description,
				start: "2021",
				end: "2022",
			},
		],
	}).experiences;
	assert.equal(job?.company, "微信支付服务");
	assert.equal(job?.title, "电话客服主管");
	assert.match(
		job?.description ?? "",
		/微信支付对账.*维护电子邮箱系统.*电话客服培训.*训练排班模型/,
	);
	assert.doesNotMatch(
		job?.description ?? "",
		/wx_hidden42|wxid_private123|hidden@/,
	);
});

test("只有岗位和日期的相同履历可去重，最近岗位按完整日期确定", async () => {
	const resume: Resume = {
		name: "合成无公司名",
		school: "",
		education: "",
		contacts: { phone: "", email: "", wechat: "" },
		experiences: [
			{
				company: "",
				title: "合成年末岗位",
				description: "全年负责",
				start: "2020",
				end: "2023",
			},
			{
				company: "",
				title: "合成年初岗位",
				description: "年初负责",
				start: "2022",
				end: "2023-01",
			},
		],
	};
	const first = await ingest("missing company original", resume);
	const repeat = await ingest("missing company second file", resume);
	assert.equal(first.status, "added");
	assert.equal(repeat.status, "duplicate");
	assert.equal(repeat.person_id, first.person_id);
	const { rows } = await withReadSnapshot({ account: OWNER }, (c) =>
		c.query("select recent_title from person_card where person_id=$1", [
			first.person_id,
		]),
	);
	assert.equal(rows[0]?.recent_title, "合成年末岗位");
});

test("离线工具回执纠错、立即检索、重复版本、资料权限、同步及原件清理", async () => {
	await pool.query(
		"insert into auth_user(id,name,email,username) values ('limited','合成','limited@example.invalid','limited')",
	);
	await pool.query("insert into account_scope values('limited',$1)", [
		`${ORG}>甲`,
	]);
	const nested: ProfileRange = { visibility: "org", orgPath: `${ORG}>乙` };
	await seed([
		{
			personId: "internal-test",
			name: "内部合成人",
			org: `${ORG}>乙`,
			school: "合成学校",
			education: "本科",
			curLevel: "P9",
			segments: [
				{ title: "HR 机密岗位", months: 10 },
				{ title: "合成第二岗位", months: 12 },
			],
		},
	]);
	await pool.query(
		"update employment set emp_id='synthetic-staff' where person_id='internal-test'",
	);
	await pool.query(
		"insert into person_identity(source_id,person_id,kind,value) select source_id,person_id,'emp_id',emp_id from employment where person_id='internal-test'",
	);
	const first = await ingest("Synthetic resume", draft);
	assert.equal(first.status, "added", first.message);
	assert.ok(first.person_id);
	const sources = await visibleSources("limited", first.person_id);
	assert.equal(sources.length, 1);
	const src = sources[0];
	assert.ok(src);
	const bytes = await originals.resumeResponse("limited", src.id, true);
	assert.equal(bytes.status, 200);
	assert.deepEqual(
		new Uint8Array(await bytes.arrayBuffer()),
		pdf("Synthetic resume"),
	);
	const hit = await search({ conditions: [claim("星图平台")] }, null, {
		talentType: ["外部候选人"],
	});
	assert.equal(hit.total, 1);
	assert.equal(hit.results[0]?.person.personId, first.person_id);
	assert.equal(hit.results[0]?.person.touchIntent, "未触达");
	const { execute, probe } = listing(
		await import("#/capabilities/search/execute"),
	);
	const root = await openSearch();
	const query = {
		conditions: [
			{
				id: "both",
				label: "岗位经历",
				from: "experience",
				mode: "must",
				predicate: TRUE,
				seek: { criterion: "岗位经历", patterns: [] },
			},
		],
	} satisfies SearchSpec;
	const mixed = await probe(query, root);
	const out = await execute(query, root, {}, RESULT_MAX, "pool");
	assert.ok(out.order === "evidence");
	assert.deepEqual(mixed.whole, { total: out.unread });
	assert.equal(out.total, 0, "读完之前谁都不算确认");
	assert.equal(new Set(out.results.map((r) => r.person.talentType)).size, 2);
	assert.ok(out.results.every((r) => r.verification.status === "pending"));
	await touchStore.addTouch(OWNER, first.person_id, {
		touched: "2024-04-05",
		notes: "合成接触记录",
	});
	const savedTouch = (await visibleTouches("limited", first.person_id))[0];
	assert.equal(savedTouch?.touch.touched, "2024-04-05");
	assert.ok(savedTouch);
	assert.equal(savedTouch.canEdit, false);
	await assert.rejects(touchStore.changeTouch("limited", savedTouch.id, null));
	const jobs = await pool.query(
		"select description,end_date from experience where person_id=$1",
		[first.person_id],
	);
	assert.equal(jobs.rows[0].end_date, null);
	assert.doesNotMatch(
		jobs.rows[0].description,
		/15500000001|wx_sample|example/,
	);
	assert.equal(
		(await originals.resumeResponse("limited", src.id, false)).status,
		200,
	);
	const scopeRows = async (user: string) =>
		withReadSnapshot("all", async (c) =>
			(
				await c.query("select person_id from scope_member where user_id=$1", [
					user,
				])
			).rows.map((r) => r.person_id),
		);
	assert.ok((await scopeRows(OWNER)).includes("internal-test"));
	assert.ok((await scopeRows(OWNER)).includes(first.person_id));
	await pool.query("update auth_user set banned=true where id=$1", [OWNER]);
	try {
		assert.deepEqual(await scopeRows(OWNER), []);
		assert.equal(
			(await originals.resumeResponse(OWNER, src.id, false)).status,
			404,
		);
	} finally {
		await pool.query("update auth_user set banned=false where id=$1", [OWNER]);
	}
	const reviewOnly = await ingest("Needs manual", {
		...draft,
		name: "合成核对乙",
		reviewReason: "请核对起始年份",
		contacts: { phone: "", email: "", wechat: "" },
		school: "",
	});
	assert.equal(reviewOnly.status, "review");
	const pendingPdf = await originals.pendingResumeResponse(
		OWNER,
		reviewOnly.id,
	);
	assert.equal(pendingPdf.status, 200);
	assert.deepEqual(
		new Uint8Array(await pendingPdf.arrayBuffer()),
		pdf("Needs manual"),
	);
	for (const [key, value] of [
		["Content-Security-Policy", "sandbox"],
		["X-Content-Type-Options", "nosniff"],
		["Cache-Control", "private, no-store"],
	] as const)
		assert.equal(pendingPdf.headers.get(key), value);
	assert.match(pendingPdf.headers.get("Content-Disposition") ?? "", /^inline;/);
	assert.equal(
		(await originals.pendingResumeResponse("limited", reviewOnly.id)).status,
		404,
	);
	await api.decideImport(OWNER, reviewOnly.id, { action: "cancel" });
	assert.equal((await state(reviewOnly.id)).status, "cancelled");
	assert.equal(
		(await originals.pendingResumeResponse(OWNER, reviewOnly.id)).status,
		404,
	);
	const linkAudits = async () =>
		(
			await pool.query(
				"select count(*)::int as n from audit_event where $1=any(person_ids) and action='talent-link'",
				[first.person_id],
			)
		).rows[0].n;
	const beforeDuplicate = await linkAudits();
	const repeated = await ingest("Synthetic resume", draft);
	assert.equal(await linkAudits(), beforeDuplicate);
	assert.equal(repeated.status, "duplicate");
	assert.equal(repeated.person_id, first.person_id);
	assert.equal((await ingest("Different bytes", draft)).status, "duplicate");
	assert.equal(await linkAudits(), beforeDuplicate + 1);
	const job = draft.experiences[0];
	assert.ok(job);
	const other = await ingest("Same contact", {
		...draft,
		name: "合成人更名",
		experiences: [{ ...job, description: "另一项工作" }],
	});
	assert.equal(other.status, "review");
	for (let i = 0; i < 2; i++)
		assert.ok(
			(await api.reviewImport(OWNER, other.id)).candidates.some(
				(c) => c.personId === first.person_id,
			),
		);
	assert.deepEqual(
		(
			await pool.query(
				"select action, channel, person_ids from audit_event where resource_type='pending-resume' and resource_id=$1",
				[other.id],
			)
		).rows,
		[{ action: "view", channel: "ui", person_ids: [first.person_id] }],
		"同一天反复打开同一份待确认的简历只留一条",
	);
	await api.decideImport(OWNER, other.id, { action: "new" });
	assert.notEqual((await state(other.id)).person_id, first.person_id);
	const matched = await ingest("Internal collision", {
		...draft,
		name: "内部合成人",
		contacts: { phone: "", email: "", wechat: "" },
	});
	assert.equal(matched.status, "review");
	await api.decideImport(OWNER, matched.id, {
		action: "link",
		personId: "internal-test",
		touch: { touched: null, notes: "在职关联时跳过联系记录" },
	});
	const scoped = await withReadSnapshot({ account: "limited" }, async (c) => ({
		card: (
			await c.query("select * from person_card where person_id='internal-test'")
		).rows[0],
		titles: (
			await c.query(
				"select title from experience where person_id='internal-test'",
			)
		).rows,
	}));
	// 在职员工不能当外部候选人联系：看不到他人事资料的账号也一样，只是读不到任职信息。
	for (const account of ["limited", OWNER])
		await assert.rejects(
			touchStore.addTouch(account, "internal-test", {
				touched: null,
				notes: "联系",
			}),
			/在职员工不登记联系|这位人员不能登记联系/,
		);
	assert.deepEqual(await visibleTouches(OWNER, "internal-test"), []);
	const employeeCard = await withReadSnapshot({ account: OWNER }, (c) =>
		c.query(
			"select touch_intent,last_touched_at,next_follow_up_at from person_card where person_id='internal-test'",
		),
	);
	assert.deepEqual(employeeCard.rows, [
		{ touch_intent: "", last_touched_at: null, next_follow_up_at: null },
	]);
	assert.deepEqual(
		[
			scoped.card.emp_id,
			scoped.card.talent_type,
			scoped.card.cur_level,
			scoped.card.cur_dept_path,
			scoped.card.touch_intent,
		],
		[null, "在职员工", "", "", ""],
	);
	assert.ok(scoped.titles.every((r) => r.title !== "HR 机密岗位"));
	const restricted = await ingest(
		"Private",
		{
			...draft,
			name: "受限人",
			contacts: { email: "", phone: "", wechat: "" },
		},
		nested,
	);
	assert.equal(restricted.status, "added");
	await touchStore.addTouch(OWNER, restricted.person_id, {
		touched: null,
		notes: "受限记录",
	});
	assert.deepEqual(await visibleTouches("limited", restricted.person_id), []);
	const [privateFile] = await visibleSources(OWNER, restricted.person_id);
	assert.ok(privateFile);
	assert.equal(
		(await originals.resumeResponse("limited", privateFile.id, false)).status,
		404,
	);
	const { personDetail } = await import("#/capabilities/people/data");
	assert.equal(
		(await personDetail({ account: OWNER }, "synthetic-staff"))?.person
			.personId,
		"internal-test",
	);
	assert.equal(
		await personDetail({ account: "limited" }, "synthetic-staff"),
		null,
	);
	assert.equal(
		(await personDetail({ account: "limited" }, "internal-test"))?.person.empId,
		null,
	);
	await assert.rejects(
		api.uploadResume("limited", nested, "合成.pdf", pdf("Unauthorized")),
		/请选择权限范围内的组织/,
	);
	const blocked = await ingest(
		"No restricted match",
		{
			...draft,
			name: "受限人",
			contacts: { phone: "", email: "", wechat: "" },
			reviewReason: "核对岗位",
		},
		PUBLIC_RANGE,
		"limited",
	);
	assert.equal(blocked.status, "review");
	assert.ok(
		!(await api.reviewImport("limited", blocked.id)).candidates.some(
			(c) => c.personId === restricted.person_id,
		),
	);
	await assert.rejects(
		api.decideImport("limited", blocked.id, {
			action: "link",
			personId: restricted.person_id,
		}),
	);
	await api.decideImport("limited", blocked.id, { action: "cancel" });
	const cross = await ingest("Synthetic resume", draft, nested);
	assert.equal(cross.status, "duplicate");
	assert.equal(cross.person_id, first.person_id);
	const sync = await runTask("sync", { trigger: "cli", wait: true });
	assert.equal(sync?.failure, null);
	assert.equal((await visibleSources("limited", first.person_id)).length, 2);
	assert.equal((await visibleSources("limited", "internal-test")).length, 1);
	const freshCsv = join(dir, "synthetic-csv");
	await cp("src/capabilities/corpus/sources/sample", freshCsv, {
		recursive: true,
	});
	const employeesFile = join(freshCsv, "employees.csv");
	const [headers, ...records] = (await readFile(employeesFile, "utf8"))
		.trimEnd()
		.split("\n");
	assert.ok(headers && records[0]);
	const sample = records[0].split(",");
	sample[0] = "SYN-JOIN";
	await writeFile(
		employeesFile,
		`${[
			`${headers},linked_person_id`,
			...records.map((row) => `${row},`),
			`${sample.join(",")},${restricted.person_id}`,
		].join("\n")}\n`,
	);
	const current = process.env.TALENT_CSV_DIR;
	process.env.TALENT_CSV_DIR = freshCsv;
	try {
		assert.equal(
			(await runTask("sync", { trigger: "cli", wait: true, part: "people" }))
				?.failure,
			null,
		);
		assert.equal(
			(
				await pool.query(
					"select person_id from employment where emp_id='SYN-JOIN'",
				)
			).rows[0].person_id,
			restricted.person_id,
		);
		assert.equal((await visibleSources(OWNER, restricted.person_id)).length, 1);
		const valid = await readFile(employeesFile, "utf8");
		const linkedRow = `${sample.join(",")},${restricted.person_id}`;
		const conflicting = linkedRow.replace("SYN-JOIN", "SYN-OTHER");
		for (const [input, message] of [
			[`${valid}${conflicting}\n`, /多个工号/],
			[
				valid.replace(linkedRow, `${sample.join(",")},\n${conflicting}`),
				/多个工号/,
			],
			[valid.replace(linkedRow, conflicting), /已绑定其他在职工号/],
		] as const) {
			await writeFile(employeesFile, input);
			const result = await runTask("sync", {
				trigger: "cli",
				wait: true,
				part: "people",
			});
			assert.match(result?.failure ?? "", message);
			const assignments = await pool.query(
				"select emp_id,person_id from employment where emp_id in ('SYN-JOIN','SYN-OTHER')",
			);
			assert.deepEqual(assignments.rows, [
				{ emp_id: "SYN-JOIN", person_id: restricted.person_id },
			]);
		}
		await writeFile(employeesFile, valid);
	} finally {
		process.env.TALENT_CSV_DIR = current ?? "";
	}

	const knowledgeDir = join(dir, "synthetic-knowledge");
	await cp(freshCsv, knowledgeDir, { recursive: true });
	await rm(join(knowledgeDir, "employees.csv"));
	process.env.TALENT_CSV_DIR = knowledgeDir;
	try {
		assert.equal(
			(await runTask("sync", { trigger: "cli", wait: true, part: "knowledge" }))
				?.failure,
			null,
		);
		assert.equal(
			(await pool.query("select from employment where emp_id='SYN-JOIN'"))
				.rowCount,
			1,
		);
	} finally {
		process.env.TALENT_CSV_DIR = current ?? "";
	}
	const blob = (
		await pool.query(
			"select sha256 from resume_file f join profile_source s on s.resume_file_id=f.id where s.id=$1",
			[src.id],
		)
	).rows[0].sha256;
	await touchStore.addTouch("limited", first.person_id, {
		touched: null,
		notes: "另一账号的记录",
	});
	const sharedHistory = await visibleTouches(OWNER, first.person_id);
	const ranges = await visibleSources(OWNER, first.person_id);
	assert.deepEqual(ranges.map((s) => s.visibility).sort(), [
		"org",
		"public",
		"public",
	]);
	for (const s of ranges.filter((s) => s.visibility === "public"))
		assert.deepEqual(await removeSource(OWNER, s.id), {
			removedPerson: false,
			needsDerive: false,
		});
	assert.deepEqual(await visibleTouches(OWNER, first.person_id), sharedHistory);
	assert.deepEqual(await visibleTouches("limited", first.person_id), []);
	assert.equal(
		(await originals.resumeResponse(OWNER, src.id, false)).status,
		404,
	);
	assert.deepEqual(
		new Uint8Array(await files.get(blob)),
		pdf("Synthetic resume"),
	);
	const [nestedSource] = await visibleSources(OWNER, first.person_id);
	assert.ok(nestedSource);
	await runCommand(ownerActor, "ui", {
		kind: "delete_source",
		sourceId: nestedSource.id,
	});
	assert.equal(await personDetail({ account: OWNER }, first.person_id), null);
	const cached = async () =>
		(
			await pool.query(
				"select from conclusion where kind='resume_parse' and input_key=$1",
				[blob],
			)
		).rowCount;
	assert.equal(await cached(), 1);
	// 刚登记的文件可能正在上传途中，还没人引用也先留着。
	await originals.collectFiles();
	assert.ok(await files.get(blob));
	await pool.query(
		"update resume_file set created_at = now() - interval '1 hour' where sha256=$1",
		[blob],
	);
	await originals.collectFiles();
	await assert.rejects(files.get(blob));
	assert.equal(await cached(), 0, "原件删了，按它缓存的解析结果一起删");
	const audit = await pool.query(
		"select action from audit_event where $1=any(person_ids)",
		[first.person_id],
	);
	for (const a of [
		"talent-add",
		"talent-link",
		"resume-preview",
		"resume-download",
		"talent-remove",
	])
		assert.ok(audit.rows.some((r) => r.action === a));
});

test("人工选择新建档案优先于编辑后完全相同的姓名、联系信息与经历", async () => {
	const original: Resume = {
		...draft,
		name: "合成独立裁决",
		contacts: { phone: "", email: "separate@example.invalid", wechat: "" },
		experiences: [
			{
				company: "合成独立公司",
				title: "合成岗位",
				start: "2020",
				end: "2021",
				description: "合成项目经历",
			},
		],
	};
	const first = await ingest("Distinct identity baseline", original);
	assert.equal(first.status, "added");
	const second = await ingest("Different original manually corrected", {
		...original,
		name: "合成待核对",
	});
	assert.equal(second.status, "review");
	await api.decideImport(OWNER, second.id, { action: "new", draft: original });
	const created = await state(second.id);
	assert.equal(created.status, "added");
	assert.notEqual(created.person_id, first.person_id);
	const repeated = await ingest("Distinct identity baseline", original);
	assert.equal(repeated.status, "duplicate");
	assert.equal(repeated.person_id, first.person_id);
	const ambiguous = await ingest("Separate original matching both", original);
	assert.equal(ambiguous.status, "review");
	await api.decideImport(OWNER, ambiguous.id, { action: "cancel" });
	for (const person of [first.person_id, created.person_id]) {
		assert.equal((await visibleSources(OWNER, person)).length, 1);
		assert.equal(
			(
				await pool.query(
					"select from audit_event where $1=any(person_ids) and action='talent-add'",
					[person],
				)
			).rowCount,
			1,
		);
	}
});

test("从档案页上传新版简历直接并入这个人；核对时改过草稿、同一份原件再次并入，都落在选中的人身上", async () => {
	const outsider = await account("target-outsider", [`${ORG}>目标外部门`]);
	await seed([
		{
			personId: "target-org-anchor",
			name: "合成目标部门员工",
			org: `${ORG}>目标部门`,
			segments: [{ title: "目标部门岗位", months: 12 }],
		},
	]);
	const range: ProfileRange = {
		visibility: "org",
		orgPath: `${ORG}>目标部门`,
	};
	const base: Resume = {
		...draft,
		name: "合成指定归属",
		contacts: { phone: "15500000071", email: "", wechat: "" },
		experiences: [
			{
				company: "合成起点公司",
				title: "起点岗位",
				start: "2018-01",
				end: "2020-12",
				description: "起点工作",
			},
		],
	};
	const first = await ingest("Targeted baseline", base, range);
	assert.equal(first.status, "added");
	const person: string = first.person_id;

	// 新版简历的姓名写法、联系方式与经历都对不上原来的人，靠上传时指定的归属并入。
	const renewed: Resume = {
		...base,
		name: "合成指定归属（新版）",
		contacts: { phone: "15500000072", email: "", wechat: "" },
		experiences: [
			{
				company: "合成后续公司",
				title: "后续岗位",
				start: "2021-01",
				end: "至今",
				description: "后续工作",
			},
		],
	};
	answerResume(renewed);
	const targeted = await api.uploadResume(
		OWNER,
		range,
		"新版.pdf",
		pdf("Targeted new version"),
		null,
		person,
	);
	await api.processNextResume(resumeParser);
	const added = await state(targeted);
	assert.equal(added.status, "added");
	assert.equal(added.person_id, person);
	assert.deepEqual(
		(await visibleSources(OWNER, person)).map((s) => [s.filename, s.latest]),
		[
			["新版.pdf", true],
			["合成.pdf", false],
		],
	);
	await assert.rejects(
		api.uploadResume(
			outsider,
			PUBLIC_RANGE,
			"越权.pdf",
			pdf("Targeted by outsider"),
			null,
			person,
		),
		/找不到这个人的档案/,
	);

	const unclear: Resume = {
		...base,
		name: "合成待定归属",
		contacts: { phone: "15500000073", email: "", wechat: "" },
		experiences: [
			{
				company: "合成另一家",
				title: "另一岗位",
				start: "2015",
				end: "",
				description: "",
			},
		],
	};
	const completed: Resume = {
		...unclear,
		experiences: [{ ...unclear.experiences[0], end: "2016" }],
	} as Resume;
	const pending = await ingest("Targeted needs review", unclear, range);
	assert.equal(pending.status, "review");
	// 看不到这个人的账号把同一份原件传到全公司可见范围，只能另建一个人。
	const foreign = await ingest(
		"Targeted needs review",
		unclear,
		PUBLIC_RANGE,
		outsider,
	);
	assert.equal(foreign.status, "review");
	await assert.rejects(
		api.decideImport(outsider, foreign.id, {
			action: "link",
			personId: person,
			draft: completed,
		}),
		/找不到可关联的档案/,
	);
	await api.decideImport(outsider, foreign.id, {
		action: "new",
		draft: completed,
	});
	assert.notEqual((await state(foreign.id)).person_id, person);
	await api.decideImport(OWNER, pending.id, {
		action: "link",
		personId: person,
		draft: completed,
	});
	const linked = await state(pending.id);
	assert.equal(linked.status, "added");
	assert.equal(linked.person_id, person);
	assert.equal((await visibleSources(OWNER, person)).length, 3);
	const titles = async () =>
		(
			await pool.query<{ title: string }>(
				"select title from experience where person_id=$1 order by title",
				[person],
			)
		).rows.map((row) => row.title);
	assert.deepEqual(await titles(), ["另一岗位"]);

	// 这份原件已在两个人名下，再传一次要人工核对；核对时的更正写回选中那个人已有的这一份，不另起一版、也不丢。
	const again = await ingest("Targeted needs review", unclear, range);
	assert.equal(again.status, "review");
	await api.decideImport(OWNER, again.id, {
		action: "link",
		personId: person,
		draft: {
			...completed,
			school: "合成更正学校",
			experiences: [{ ...completed.experiences[0], title: "更正后的岗位" }],
		} as Resume,
	});
	assert.equal((await state(again.id)).status, "added");
	const sources = await visibleSources(OWNER, person);
	assert.equal(sources.length, 3);
	assert.deepEqual(sources[0]?.periods, [
		{
			company: "合成另一家",
			title: "更正后的岗位",
			start: "2015",
			end: "2016",
		},
	]);
	assert.deepEqual(await titles(), ["更正后的岗位"]);
	const {
		rows: [card],
	} = await pool.query<{ school: string }>(
		"select school from profile_source where id=$1",
		[sources[0]?.id],
	);
	assert.equal(card?.school, "合成更正学校");
	assert.equal(
		(
			await pool.query(
				"select from audit_event where $1=any(person_ids) and action='talent-link'",
				[person],
			)
		).rowCount,
		3,
	);
});

test("其他账号可补传但不能删除别人上传的资料，同一采集时刻按发布次序选版并保留缺失的联系方式", async () => {
	const author = "version-author",
		reader = "version-reader";
	for (const id of [author, reader])
		await pool.query(
			"insert into auth_user(id,name,email,username) values($1,$1,$2,$1)",
			[id, `${id}@example.invalid`],
		);
	const ongoing = {
		company: "合成长期公司",
		title: "长期主业",
		start: "2017-02",
		end: "至今",
		description: "长期工作",
	};
	const finished = {
		company: "合成短期公司",
		title: "短期兼职",
		start: "2022",
		end: "2023",
		description: "短期工作",
	};
	const original: Resume = {
		...draft,
		name: "合成版本顺序",
		contacts: {
			phone: "15500000055",
			email: "versioned@example.invalid",
			wechat: "sample_version",
		},
		experiences: [ongoing, finished],
	};
	async function version(file: string, r: Resume, actor = author) {
		answerResume(r);
		const task = await api.uploadResume(
			actor,
			PUBLIC_RANGE,
			`${file}.pdf`,
			pdf(file),
		);
		await pool.query(
			"update resume_import set created_at='2025-04-07T00:00:00Z' where id=$1",
			[task],
		);
		await api.processNextResume(resumeParser);
		return state(task);
	}
	// 强制首版 ID 字典序最小，以验证选版依据发布次序而非 UUID 排序。
	await pool.query(
		"alter table profile_source alter column id set default '00000000-0000-0000-0000-000000000000'",
	);
	const first = await version("First version", original).finally(() =>
		pool.query(
			"alter table profile_source alter column id set default gen_random_uuid()::text",
		),
	);
	assert.equal(first.status, "added");
	const preservedPhrases = () =>
		pool.query<{ id: number; route: string; extract_applied: string }>(
			`select e.id,ep.route,e.extract_applied
			 from experience e join experience_phrase ep on ep.experience_id=e.id
			 where e.person_id=$1 and e.title=$2 order by ep.route`,
			[first.person_id, finished.title],
		);
	const { rows: initialPhrases } = await preservedPhrases();
	const segmentId = initialPhrases[0]?.id;
	assert.ok(segmentId);
	// 模拟这段经历已经解析过：多出一条技能，水位记着解析版本。
	await pool.query(
		`with skill as (insert into phrase(text) values('合成技能') returning id)
		 insert into experience_phrase(experience_id,route,phrase_id) select $1,'skill',id from skill`,
		[segmentId],
	);
	await pool.query(
		"update experience set extract_applied='extract-v1:合成' where id=$1",
		[segmentId],
	);
	const { rows: publishedPhrases } = await preservedPhrases();
	assert.deepEqual(
		publishedPhrases.map((row) => row.route),
		["company", "skill", "title"],
	);
	const updated = {
		...original,
		contacts: { phone: "15500000056", email: "", wechat: "" },
		experiences: [{ ...ongoing, title: "更新后的主业" }, finished],
	};
	const shared = await version("Another account", updated, reader);
	assert.equal(shared.status, "review");
	await api.decideImport(reader, shared.id, {
		action: "link",
		personId: first.person_id,
	});
	assert.equal((await state(shared.id)).status, "added");
	let sources = await visibleSources(reader, first.person_id);
	assert.equal(sources.length, 2);
	const authored = sources.at(-1);
	assert.ok(authored && !authored.can_remove && sources[0]?.can_remove);
	await assert.rejects(
		removeSource(reader, authored.id),
		/只有上传这份资料的人或管理员可以删除/,
	);
	assert.deepEqual(sources[0]?.contacts, {
		...original.contacts,
		phone: updated.contacts.phone,
	});
	for (let i = 1; i <= 3; i++) {
		const current = {
			...updated,
			experiences: [{ ...ongoing, title: `新版主业${i}` }, finished],
		};
		const task = await version(`Revision ${i}`, current);
		assert.equal(task.status, "review");
		await api.decideImport(author, task.id, {
			action: "link",
			personId: first.person_id,
		});
		sources = await visibleSources(reader, first.person_id);
		assert.equal(sources[0]?.filename, `Revision ${i}.pdf`);
		assert.equal(sources.length, i + 2);
		assert.deepEqual(sources[0]?.contacts, {
			...original.contacts,
			phone: updated.contacts.phone,
		});
		const { rows } = await withReadSnapshot({ account: reader }, (c) =>
			c.query(
				"select c.recent_title,c.recent_company,s.filename from person_card c join profile_source s using(person_id) where c.person_id=$1 and exists(select from experience e where e.source_id=s.id)",
				[first.person_id],
			),
		);
		assert.deepEqual(rows, [
			{
				recent_title: `新版主业${i}`,
				recent_company: ongoing.company,
				filename: `Revision ${i}.pdf`,
			},
		]);
	}
	assert.deepEqual((await preservedPhrases()).rows, publishedPhrases);
	const { contactKeys } = await import("#/platform/db/identity-keys");
	const refreshed = await pool.query(
		"select kind,value from person_identity where person_id=$1 order by kind",
		[first.person_id],
	);
	assert.deepEqual(
		refreshed.rows,
		contactKeys({ ...original.contacts, phone: updated.contacts.phone }).sort(
			(a, b) => a.kind.localeCompare(b.kind),
		),
	);
});

test("asReader 在应用异常和 SQL 异常后恢复写入角色，并保留原始异常", async () => {
	const { asReader } = await import("#/platform/db/snapshot");
	const client = await pool.connect();
	try {
		await client.query("begin");
		const role = async () =>
			(await client.query("select current_user as role")).rows[0].role;
		const writer = await role();
		await client.query(
			"select set_config('talent.scope','outer-test-scope',true)",
		);
		const scope = async () =>
			(await client.query("select current_setting('talent.scope') as scope"))
				.rows[0].scope;
		await asReader(client, OWNER, async () => {
			assert.equal(await scope(), OWNER);
			await asReader(client, "nested-test-account", async () =>
				assert.equal(await scope(), "nested-test-account"),
			);
			assert.equal(await role(), "talent_reader");
			assert.equal(await scope(), OWNER);
		});
		assert.equal(await role(), writer);
		assert.equal(await scope(), "outer-test-scope");

		await assert.rejects(
			asReader(client, OWNER, async () => {
				assert.equal(await role(), "talent_reader");
				throw new Error("synthetic failure");
			}),
			/synthetic failure/,
		);
		assert.equal(await role(), writer);
		await assert.rejects(
			asReader(client, OWNER, () => client.query("select 1/0")),
			{ code: "22012" },
		);
		assert.equal(await role(), writer);
	} finally {
		await client.query("rollback");
		client.release();
	}
});

test("等待发布期间同范围可复用的资料被删除，下一轮按这份文件已有的解析结果重新入库，不再读一遍模型", async () => {
	const token = "removable pdf";
	const removed = {
		...draft,
		name: "合成已删资料",
		contacts: { phone: "", email: "", wechat: "" },
	};
	assert.equal((await ingest(token, removed)).status, "added");
	const id = await api.uploadResume(
		OWNER,
		PUBLIC_RANGE,
		"合成原件.pdf",
		pdf(token),
	);
	// 另一个正在认人的事务占着身份锁，导入任务排在它后面等发布。
	const writer = await pool.connect();
	await writer.query("begin");
	await writer.query(
		"select pg_advisory_xact_lock(hashtextextended('talent_identity:' || current_schema(), 0))",
	);
	const {
		rows: [holder],
	} = await writer.query<{ pid: number }>("select pg_backend_pid() as pid");
	const attempt = api.processNextResume(resumeParser);
	try {
		const deadline = Date.now() + 4000;
		let blocked = false;
		while (Date.now() < deadline && !blocked) {
			// 活动视图在一个事务里只取一次快照，所以从事务外面的连接看谁在等。
			const { rows } = await pool.query<{ blocked: boolean }>(
				"select exists(select from pg_stat_activity where $1::int=any(pg_blocking_pids(pid))) as blocked",
				[holder?.pid],
			);
			blocked = !!rows[0]?.blocked;
			if (!blocked) await new Promise((resolve) => setTimeout(resolve, 5));
		}
		assert.ok(blocked, "导入任务正在等待发布");
		await writer.query(
			"delete from profile_source where resume_file_id=(select file_id from resume_import where id=$1)",
			[id],
		);
		await writer.query("commit");
	} finally {
		if (writer.getTransactionStatus() !== "I") await writer.query("rollback");
		writer.release();
		await attempt;
	}
	assert.equal((await state(id)).status, "queued");
	const trace = answerResume({ ...removed, name: "模型不该再被问到" });
	await api.processNextResume(resumeParser);
	const stored = await state(id);
	assert.equal(stored.status, "added");
	assert.deepEqual(trace.tools, [], "同一份文件解析过一次，结果按文件内容复用");
	const result = await withReadSnapshot({ account: OWNER }, (c) =>
		c.query("select name from person_card where person_id=$1", [
			stored.person_id,
		]),
	);
	assert.equal(result.rows[0]?.name, "合成已删资料");
});

test("中断后继续发布已解析的草稿，显式重试才再次解析原件", async () => {
	const cached = {
		...draft,
		name: "合成恢复发布",
		contacts: { phone: "", email: "", wechat: "" },
		school: "",
		education: "" as const,
	};
	const next = { ...cached, name: "合成重新解析" };
	const task = await api.uploadResume(
		OWNER,
		PUBLIC_RANGE,
		"合成恢复.pdf",
		pdf("resume checkpoint"),
	);
	await pool.query(
		"update resume_import set status='processing',draft=$2 where id=$1",
		[task, cached],
	);
	const trace = answerResume(next);
	assert.equal(await api.processNextResume(resumeParser), "published");
	assert.equal(trace.tools.length, 0);
	const saved = await state(task);
	assert.equal(
		(
			await withReadSnapshot({ account: OWNER }, (c) =>
				c.query("select name from person_card where person_id=$1", [
					saved.person_id,
				]),
			)
		).rows[0]?.name,
		cached.name,
	);
	const retry = await api.uploadResume(
		OWNER,
		PUBLIC_RANGE,
		"合成重试.pdf",
		pdf("resume reparse"),
	);
	await pool.query(
		"update resume_import set status='failed',draft=$2 where id=$1",
		[retry, cached],
	);
	await api.decideImport(OWNER, retry, "retry");
	await api.processNextResume(resumeParser);
	assert.ok(trace.tools.includes("submit_resume"));
});
test("解析失败按阶段记录脱敏原因，上传者可预览失败原件，队列未启动也能唤醒", async () => {
	const { wakeIngestionJob } = await import("#/platform/jobs/queue");
	await wakeIngestionJob("derive");
	const logs: unknown[][] = [];
	const originalError = console.error,
		model = process.env.RESUME_MODEL,
		endpoint = process.env.RESUME_BASE_URL;
	assert.ok(model && endpoint);
	console.error = (...args) => {
		logs.push(args);
	};
	delete process.env.RESUME_MODEL;
	try {
		const failed = await ingest("synthetic-private@example.invalid", draft);
		assert.equal(failed.status, "failed");
		assert.equal(failed.message, "没读出来，请对照原件填写");
		assert.equal(
			(await originals.pendingResumeResponse(OWNER, failed.id)).status,
			200,
		);
		assert.equal(
			(await originals.pendingResumeResponse("not-the-owner", failed.id))
				.status,
			404,
		);
		assert.ok(logs.some((log) => JSON.stringify(log).includes("端点未配置")));
		process.env.RESUME_MODEL = model;
		process.env.RESUME_BASE_URL = `${endpoint}/synthetic-private`;
		const rejected = await ingest("Private endpoint error", draft);
		assert.equal(rejected.status, "failed");
		assert.ok(logs.some((log) => JSON.stringify(log).includes("HTTP 404")));
		const damaged = await api.uploadResume(
			OWNER,
			PUBLIC_RANGE,
			"合成.pdf",
			new TextEncoder().encode("%PDF-broken"),
		);
		await api.processNextResume(resumeParser);
		assert.equal((await state(damaged)).status, "failed");
		assert.ok(logs.some((log) => JSON.stringify(log).includes("PDF 解析")));
		assert.doesNotMatch(
			JSON.stringify(logs),
			/synthetic-private|example\.invalid|合成\.pdf|15500000001/,
		);
	} finally {
		console.error = originalError;
		process.env.RESUME_MODEL = model;
		process.env.RESUME_BASE_URL = endpoint;
	}
});

test("上传和核对中的接触记录随入库发布，多人共享名单与详情并按作者修改", async () => {
	const author = "touch-author",
		peer = "touch-peer",
		admin = "touch-admin",
		org = "合成接触业务组";
	const range: ProfileRange = { visibility: "org", orgPath: org };
	for (const id of [author, peer, admin]) {
		await pool.query(
			"insert into auth_user(id,name,email,username,role) values($1,$1,$2,$1,$3)",
			[id, `${id}@example.invalid`, id === admin ? "admin" : "user"],
		);
		await pool.query(
			"insert into account_scope(user_id,org_path) values($1,$2)",
			[id, org],
		);
	}
	await seed([
		{
			personId: "touch-staff",
			name: "合成接触员工",
			org,
			segments: [{ title: "合成岗位", months: 12 }],
		},
	]);
	const job = {
		company: "合成海桥实业",
		title: "合成设备工程师",
		start: "2021-03",
		end: "至今",
		description: "设计合成测试设备",
	};
	const resume: Resume = {
		...draft,
		name: "合成接触样本",
		contacts: { email: "touch-test@example.invalid", phone: "", wechat: "" },
		experiences: [job],
	};
	const firstTouch = { touched: "2024-03-06", notes: "初次沟通" };
	answerResume(resume);
	const task = await api.uploadResume(
		author,
		range,
		"初版.pdf",
		pdf("touch initial"),
		firstTouch,
	);
	assert.equal(await api.processNextResume(resumeParser), "published");
	const published = await state(task);
	assert.equal(published.status, "added");
	assert.equal(published.touch, null);
	const person = published.person_id as string;
	const originalTouch = { touched: "2024-03-07", notes: "尚待核对" };
	answerResume({
		...resume,
		experiences: [{ ...job, description: "改进合成测试设备" }],
	});
	const revision = await api.uploadResume(
		peer,
		range,
		"新版.pdf",
		pdf("touch revision"),
		originalTouch,
	);
	await api.processNextResume(resumeParser);
	assert.deepEqual(
		(await api.reviewImport(peer, revision)).touch,
		originalTouch,
	);
	await assert.rejects(api.reviewImport(author, revision));
	const revised = { touched: "2024-04-05", notes: "二次沟通" };
	await api.decideImport(peer, revision, {
		action: "link",
		personId: person,
		touch: revised,
	});
	assert.equal((await state(revision)).touch, null);
	const sources = await visibleSources(author, person);
	assert.deepEqual(
		sources.map((s) => [s.latest, s.visibility, s.org_path]),
		[
			[true, "org", org],
			[false, "org", org],
		],
	);
	const [revisionSource, initialSource] = sources;
	assert.ok(revisionSource && initialSource);
	const history = await visibleTouches(author, person);
	assert.ok(history);
	assert.deepEqual(
		history.map(({ author, touch: { touched, notes }, canEdit }) => ({
			author,
			touched,
			notes,
			canEdit,
		})),
		[
			{ author: peer, ...revised, canEdit: false },
			{ author, ...firstTouch, canEdit: true },
		],
	);
	const second = history[0];
	assert.ok(second);
	await assert.rejects(touchStore.changeTouch(author, second.id, null));
	await touchStore.changeTouch(peer, second.id, {
		...revised,
		notes: "确认后续意向",
	});
	await touchStore.addTouch(peer, person, {
		touched: "2024-05-02",
		notes: "",
	});
	const repeat = await api.uploadResume(
		peer,
		range,
		"同一版.pdf",
		pdf("touch revision"),
		{ touched: null, notes: "约定稍后联系" },
	);
	assert.equal(await api.processNextResume(resumeParser), "processed");
	assert.equal((await state(repeat)).status, "duplicate");
	await assert.rejects(
		api.decideImport(peer, repeat, { action: "link", personId: person }),
	);
	const details = await visibleTouches(peer, person);
	assert.equal(details.length, 4);
	const board = await candidateBoard(peer, {
		q: resume.name,
		tab: "members",
		page: 5,
	});
	assert.equal(board.list.tab, "members");
	assert.deepEqual(board.list.table.rows, [
		{
			personId: person,
			name: resume.name,
			talentType: "外部候选人",
			curDept: "",
			curTitle: "",
			curLevel: "",
			recentCompany: job.company,
			recentTitle: job.title,
			ownerId: author,
			ownerName: author,
			ownerProtected: true,
			lastTouchedAt: details[0]?.created ?? "",
			touchIntent: "已联系未明确",
			nextFollowUpAt: null,
			latestNotes: "约定稍后联系",
		},
	]);
	assert.equal(board.list.table.page, 1);
	const inbox = await candidateBoard(peer, { tab: "imports", page: 1 });
	assert.equal(inbox.list.tab, "imports");
	assert.equal(inbox.list.table.total, 2);
	await assert.rejects(
		removeSource(peer, initialSource.id),
		/只有上传这份资料的人或管理员可以删除/,
	);
	await touchStore.changeTouch(admin, second.id, null);
	const { peoplePage, personDetail } = await import(
		"#/capabilities/people/data"
	);
	const scope = { account: peer };
	const table = await peoplePage(scope, "海桥", 1);
	assert.equal(table.total, 1);
	assert.equal(table.rows[0]?.personId, person);
	const workbench = await personDetail(scope, person);
	assert.ok(workbench);
	assert.deepEqual(
		workbench.sources.map((s) => s.org_path),
		[org, org],
	);
	const { createElement } = await import("react");
	const { visibleText } = await import("./render");
	const { routed } = await import("./routed");
	const { PeopleTable } = await import(
		"#/routes/data/-components/people-table"
	);
	const { Person } = await import("#/routes/s/$turnId/-components/person");
	const tableHtml = await routed(
		() =>
			createElement(PeopleTable, {
				list: table,
				q: "海桥",
				selected: undefined,
				today: "2026-12-02",
			}),
		{ path: "/data" },
	);
	assert.ok(visibleText(tableHtml).includes(`${job.company} · ${job.title}`));
	const page = await routed(
		() =>
			createElement(Person, {
				data: { ...workbench, lists: { members: [], matches: [] } },
				evidence: [],
				today: "2026-12-03",
				turnIds: [],
			}),
		{ path: "/s/$turnId/p/$personId", url: "/s/test/p/sample" },
	);
	const header = visibleText(page);
	for (const label of [`${job.company} · ${job.title}`, resume.school])
		assert.ok(header.includes(label), label);
	assert.doesNotMatch(header, /招聘渠道|入职时间|人才池/);
	await pool.query("update auth_user set banned=true where id=$1", [admin]);
	await assert.rejects(touchStore.addTouch(admin, person, firstTouch));
	await assert.rejects(
		touchStore.changeTouch(admin, details[0]?.id ?? 0, null),
	);
	assert.deepEqual(await visibleTouches(admin, person), []);
	await pool.query("delete from account_scope where user_id=$1", [peer]);
	assert.deepEqual(await visibleSources(peer, person), []);
	assert.equal((await peoplePage(scope, "海桥", 1)).total, 0);
	const hidden = await candidateBoard(peer, {
		q: resume.name,
		tab: "members",
		page: 1,
	});
	assert.equal(hidden.list.table.total, 0);
	await assert.rejects(touchStore.addTouch(peer, person, firstTouch));
	const peerEntry = details.find(
		(t) => t.author === peer && t.touch.notes === "约定稍后联系",
	);
	assert.ok(peerEntry);
	await assert.rejects(touchStore.changeTouch(peer, peerEntry.id, null));
	await pool.query(
		"insert into account_scope(user_id,org_path) values($1,$2)",
		[peer, org],
	);
	assert.deepEqual(await removeSource(author, initialSource.id), {
		removedPerson: false,
		needsDerive: false,
	});
	assert.equal((await visibleTouches(author, person)).length, 3);
	assert.deepEqual(await removeSource(peer, revisionSource.id), {
		removedPerson: true,
		needsDerive: false,
	});
	assert.equal(
		(await pool.query("select from person_touch where person_id=$1", [person]))
			.rowCount,
		0,
	);
});

test("最近联系分桶与求职意向按人计数，目录日期条件与名单一致", async () => {
	const school = "合成触达测试学院";
	async function candidate(name: string) {
		const row = await ingest(name, {
			...draft,
			name,
			school,
			contacts: { email: "", phone: "", wechat: "" },
			experiences: [
				{
					company: name,
					title: "合成岗位",
					start: "2020-01",
					end: "2022-12",
					description: "合成项目",
				},
			],
		});
		assert.equal(row.status, "added");
		return row.person_id as string;
	}
	const person = await candidate("合成测试甲");
	const peer = await candidate("合成测试乙");
	const spec = (where: string) => ({
		conditions: [
			written({
				id: "candidate",
				from: "person",
				mode: "must",
				label: "合成候选人",
				params: { school },
				where: `p.school=:school and (${where})`,
			}),
		],
	});
	const candidateQuery = spec("p.talent_type='外部候选人'");
	const byCondition = (where: string) => search(spec(where), null);
	const untouched = await search(
		candidateQuery,
		null,
		{
			touchIntent: ["未触达"],
			touchRecency: ["从未联系"],
		},
		1,
	);
	assert.equal(untouched.total, 2);
	assert.deepEqual(untouched.facets.touchRecency, [
		{ value: "从未联系", n: 2 },
	]);

	assert.equal(untouched.results.length, 1);
	const full = await search(
		candidateQuery,
		null,
		{ touchRecency: ["从未联系"] },
		2,
	);
	assert.deepEqual(
		full.results.map((r) => r.person.personId).sort(),
		[person, peer].sort(),
	);
	for (const [intent, follow, notes] of [
		[null, null, " "],
		["未知状态", null, "备注"],
		[null, "2024-04-01", "备注"],
	]) {
		await assert.rejects(
			pool.query(
				"insert into person_touch(person_id,touched_at,intent,next_follow_up_at,notes) values ($1,$2,$3,$4,$5)",
				[person, follow ? "2024-04-05" : null, intent, follow, notes],
			),
			{ code: "23514" },
		);
	}
	await touchStore.addTouch(OWNER, person, {
		touched: "2024-04-10",
		intent: "开放可聊",
		nextFollowUp: "2024-05-10",
		notes: "",
	});
	assert.equal(
		(
			await byCondition(
				"p.touch_intent='开放可聊' and p.next_follow_up_at <= current_date",
			)
		).total,
		1,
	);
	await touchStore.addTouch(OWNER, person, {
		touched: "2024-04-11",
		notes: "第二次联系",
	});
	const quiet = await search(candidateQuery, null, {
		touchIntent: ["开放可聊"],
		touchRecency: ["半年以上未联系"],
	});
	assert.equal(quiet.total, 1);
	assert.equal(quiet.results[0]?.person.lastTouchedAt, "2024-04-11");
	const due = await byCondition(
		"p.touch_intent='开放可聊' and p.next_follow_up_at <= current_date",
	);
	assert.equal(due.total, 0);
	const candidates = await byCondition(
		"p.touch_intent='开放可聊' and p.last_touched_at < current_date-interval '6 months' and p.next_follow_up_at is null",
	);
	assert.deepEqual(
		candidates.results.map((r) => r.person.personId),
		[person],
	);
	const recentDates = (
		await pool.query<{
			day: string;
			bucket: string;
		}>(`select day::date::text,bucket from (values
		(current_date-interval '6 months','半年以上未联系'), (current_date-31,'1–6个月'),(current_date-30,'30天内联系')) d(day,bucket)`)
	).rows;
	for (const { day, bucket } of recentDates) {
		await touchStore.addTouch(OWNER, person, {
			touched: day,
			notes: "日期边界",
		});
		const filtered = await search(candidateQuery, null, {
			touchRecency: [bucket],
		});
		assert.equal(filtered.total, 1, bucket);
		assert.deepEqual(
			new Map(filtered.facets.touchRecency.map((f) => [f.value, f.n])),
			new Map([
				[bucket, 1],
				["从未联系", 1],
			]),
		);
	}
	const recent = await byCondition(
		"p.touch_intent='开放可聊' and p.last_touched_at >= current_date-interval '30 days'",
	);
	assert.equal(recent.total, 1);
	// 没填联系日期的登记按登记那天算联系过，两种「从未联系」的说法始终指同一批人。
	await touchStore.addTouch(OWNER, peer, { touched: null, notes: "没填日期" });
	const undated = await search(candidateQuery, null, {
		touchRecency: ["30天内联系"],
	});
	assert.equal(undated.total, 2);
	for (const never of [
		"p.talent_type='外部候选人' and p.last_touched_at is null",
		"p.talent_type='外部候选人' and p.touch_intent='未触达'",
	])
		assert.equal((await byCondition(never)).total, 0);
});

test("并发登记后，已有快照内的名片与流水仍对应同一时刻", async () => {
	const { person_id: person, status } = await ingest("touch snapshot", {
		...draft,
		name: "合成快照测试",
		school: "快照学院",
		contacts: { phone: "", wechat: "", email: "" },
		experiences: [
			{
				title: "合成测试岗",
				company: "快照公司",
				description: "快照核对",
				start: "2020-02",
				end: "2023-01",
			},
		],
	});
	assert.equal(status, "added");
	const scope = { account: OWNER };
	await withReadSnapshot(scope, async (c) => {
		const { rows } = await c.query(
			"select touch_intent from person_card where person_id=$1",
			[person],
		);
		assert.equal(rows[0]?.touch_intent, "未触达");
		await touchStore.addTouch(OWNER, person, {
			intent: "流程中",
			touched: "2025-04-05",
			notes: "确定意向",
		});
		assert.deepEqual(await touchStore.touchesFor(drizzle(c), person), []);
	});
	const { personDetail } = await import("#/capabilities/people/data");
	const detail = await personDetail(scope, person);
	assert.ok(detail);
	assert.equal(detail.person.touchIntent, "流程中");
	assert.equal(detail.touches.length, 1);
	assert.equal(detail.touches[0]?.touch.intent, detail.person.touchIntent);
	assert.equal(detail.touches[0]?.touch.touched, detail.person.lastTouchedAt);
	assert.equal(detail.sources.length, 1);
});

test("外部人才库按字面匹配通配符检索并分页，导入记录不分可见范围", async () => {
	const contacts = { phone: "", email: "", wechat: "" };
	const found = await ingest("library search literal", {
		...draft,
		name: "合成筛选%_成员",
		contacts,
	});
	await ingest("library search adjacent", {
		...draft,
		name: "合成筛选 XY 成员",
		contacts,
	});
	assert.equal(found.status, "added");

	const members = await candidateBoard(OWNER, {
		q: "  %_  ",
		tab: "members",
		page: 1,
	});
	assert.equal(members.q, "%_");
	assert.equal(members.list.tab, "members");
	assert.deepEqual(
		members.list.table.rows.map((row) => row.personId),
		[found.person_id],
	);
	assert.equal(members.list.table.total, 1);
	assert.equal(
		(
			await candidateBoard(OWNER, {
				q: "合成筛选",
				tab: "members",
				page: 1,
			})
		).list.table.total,
		2,
	);

	await pool.query(
		`insert into resume_import(owner_id,filename,status,message)
		select $1,'合成%_简历-'||n||'.pdf','failed','可手工核对' from generate_series(1,52) n`,
		[OWNER],
	);
	await pool.query(
		"insert into resume_import(owner_id,visibility,org_path,filename,status) values($1,'org',$2,'合成%_仅组织可见.pdf','failed'),($1,'public',null,'不匹配.pdf','failed')",
		[OWNER, `${ORG}>乙`],
	);
	const imports = await candidateBoard(OWNER, {
		q: "%_",
		tab: "imports",
		page: 2,
	});
	assert.equal(imports.list.tab, "imports");
	assert.equal(imports.list.table.total, 53);
	assert.equal(imports.list.table.from, 51);
	assert.equal(imports.list.table.rows.length, 3);
	assert.ok(
		imports.list.table.rows.every((row) => row.filename.includes("%_")),
	);
});

test("模块权限约束资料读取、删除、联系草稿与待办", async () => {
	const actor = "workbench-operator";
	await pool.query(
		"insert into auth_user(id,name,email,username) values($1,$1,$2,$1)",
		[actor, `${actor}@example.invalid`],
	);
	const empty = { email: "", phone: "", wechat: "" };
	const a = await ingest(
		"workbench A",
		{ ...draft, name: "合成工作台甲", contacts: empty },
		PUBLIC_RANGE,
		actor,
	);
	const b = await ingest(
		"workbench B",
		{ ...draft, name: "合成工作台乙", contacts: empty },
		PUBLIC_RANGE,
		actor,
	);
	assert.ok(a.person_id && b.person_id);
	const person = a.person_id;
	const day = "2026-12-01";
	const basic = {
		q: "合成工作台",
		tab: "members" as const,
		page: 1,
		today: day,
	};
	await touchStore.addTouch(actor, person, {
		touched: "2020-01-02",
		nextFollowUp: day,
		notes: "约定回访",
		intent: "流程中",
	});

	await touchStore.addTouch(OWNER, b.person_id, {
		touched: "2020-01-01",
		nextFollowUp: "2020-01-02",
		notes: "合成回访",
	});
	const [ownSource] = await visibleSources(actor, person);
	assert.ok(ownSource?.can_remove);
	assert.equal(
		(
			await candidateBoard(actor, {
				...basic,
				owner: "mine",
				follow: "due",
				intent: "流程中",
			})
		).list.table.total,
		1,
	);
	assert.deepEqual(
		(
			await candidateBoard(actor, { ...basic, sort: "follow" })
		).list.table.rows.map((row) => "personId" in row && row.personId),
		[b.person_id, person],
	);
	assert.deepEqual(
		(
			await candidateBoard(actor, { ...basic, sort: "recent" })
		).list.table.rows.map((row) => "personId" in row && row.personId),
		[person, b.person_id],
	);
	await pool.query(
		"insert into resume_import(owner_id,filename,status) values($1,'合成一.pdf','review'),($1,'合成二.pdf','failed'),($2,'合成三.pdf','failed')",
		[actor, OWNER],
	);
	assert.deepEqual(await candidateTodos(actor, day), {
		follow: 1,
		imports: 2,
	});
	assert.deepEqual(await candidateTodos(actor, "2026-11-30"), {
		follow: 0,
		imports: 2,
	});
	assert.equal(
		(
			await candidateBoard(actor, {
				...basic,
				today: "2026-11-30",
				owner: "mine",
				follow: "due",
			})
		).list.table.total,
		0,
	);
	assert.equal(
		(
			await candidateBoard(actor, {
				...basic,
				today: "2026-11-30",
				owner: "mine",
				follow: "week",
			})
		).list.table.total,
		1,
	);
	await touchStore.addTouch(actor, person, {
		touched: day,
		notes: "本次沟通结束",
	});
	assert.deepEqual(await candidateTodos(actor, day), {
		follow: 0,
		imports: 2,
	});
	assert.equal(
		(
			await candidateBoard(actor, {
				...basic,
				today: day,
				owner: "mine",
				follow: "due",
			})
		).list.table.total,
		0,
	);
	const unset = await candidateBoard(actor, {
		...basic,
		owner: "mine",
		follow: "unset",
	});
	assert.equal(unset.list.tab, "members");
	assert.equal(unset.list.table.rows[0]?.personId, person);
	assert.equal(unset.list.table.rows[0]?.nextFollowUpAt, null);
	const { personDetail } = await import("#/capabilities/people/data");
	assert.equal(
		(await personDetail({ account: actor }, person))?.person.nextFollowUpAt,
		null,
	);
	const { assistTouch } = await import("#/agents/workspace/touch-draft");
	const { actorOf } = await import("#/platform/auth/access");
	const touchActor = actorOf(
		{
			id: actor,
			name: actor,
			username: actor,
			role: null,
			poolAccess: "operate",
		},
		{ kind: "session" },
	);
	const input = { person, today: "2026-11-30", text: "下周三再聊" };
	const expected = {
		touched: input.today,
		intent: null,
		nextFollowUp: "2026-12-09",
		notes: "约定下周三再聊",
	};
	const chats: string[] = [];
	const priorThinking = process.env.LLM_ENABLE_THINKING;
	process.env.LLM_ENABLE_THINKING = "false";
	const requests: Record<string, unknown>[] = [];
	const reset = answerChat((_system, prompt, request) => {
		requests.push(request);
		chats.push(prompt);
		return expected;
	});
	try {
		assert.deepEqual(await assistTouch(touchActor, input), expected);
		assert.equal(requests[0]?.reasoning_effort, "none");
		assert.deepEqual(JSON.parse(chats[0] ?? ""), {
			calendar: {
				today: input.today,
				weekday: "周一",
				nextMonday: "2026-12-07",
				nextMonthMiddle: "2026-12-15",
			},
			text: input.text,
		});
	} finally {
		reset();
		if (priorThinking === undefined) delete process.env.LLM_ENABLE_THINKING;
		else process.env.LLM_ENABLE_THINKING = priorThinking;
	}
	assert.equal((await visibleTouches(actor, person)).length, 2);
	process.env.COPILOT_ENABLE_THINKING = "true";
	const restoreThinking = answerChat((_system, _prompt, request) => {
		assert.equal(request.tool_choice, "required");
		assert.equal(request.reasoning_effort, "medium");
		return expected;
	});
	try {
		assert.deepEqual(await assistTouch(touchActor, input), expected);
	} finally {
		delete process.env.COPILOT_ENABLE_THINKING;
		restoreThinking();
	}
	const future = answerChat(() => ({ ...expected, touched: "2026-12-09" }));
	try {
		await assert.rejects(
			assistTouch(touchActor, input),
			/有效联系记录/,
			"联系日不能晚于今天",
		);
	} finally {
		future();
	}
	await withDeployment(resolveDeployment({ TALENT_MODULES: "pool" }), () =>
		assert.rejects(assistTouch(touchActor, input), /站内 AI 助手/),
	);
	const invalid = answerChat(() => ({ ...expected, intent: "无效档位" }));
	try {
		await assert.rejects(assistTouch(touchActor, input), /有效联系记录/);
	} finally {
		invalid();
	}
	const extra = answerChat(() => ({ ...expected, extra: "合成字段" }));
	try {
		await assert.rejects(assistTouch(touchActor, input), /有效联系记录/);
	} finally {
		extra();
	}
	const setAccess = (v: string) =>
		pool.query("update auth_user set external_pool_access=$2 where id=$1", [
			actor,
			v,
		]);
	await setAccess("read");
	assert.equal((await visibleSources(actor, person)).length, 1);
	assert.ok((await visibleTouches(actor, person)).every((t) => !t.canEdit));
	assert.equal(await candidateTodos(actor), null);
	await assert.rejects(candidateBoard(actor, { ...basic, tab: "imports" }));
	await assert.rejects(candidateBoard(actor, { ...basic, pendingOnly: true }));
	await assert.rejects(touchStore.addTouch(actor, person, expected));
	await assert.rejects(removeSource(actor, ownSource.id), /维护权限/);
	await assert.rejects(assistTouch(touchActor, input));
	await assert.rejects(
		api.uploadResume(actor, PUBLIC_RANGE, "合成.pdf", pdf("blocked")),
	);
	await setAccess("none");
	await assert.rejects(candidateBoard(actor, basic));
	assert.deepEqual(await visibleSources(actor, person), []);
	assert.deepEqual(await visibleTouches(actor, person), []);
	assert.equal(await personDetail({ account: actor }, person), null);
	await setAccess("operate");
	assert.ok((await personDetail({ account: actor }, person))?.timeline.length);
	assert.deepEqual(await removeSource(actor, ownSource.id), {
		removedPerson: true,
		needsDerive: false,
	});
	assert.equal(await personDetail({ account: actor }, person), null);
	assert.deepEqual(await visibleTouches(OWNER, person), []);
});

test("外部沟通备注可检索，个人清单混合收录并随资料授权过滤", async () => {
	const { account } = await import("./fixture");
	const actor = await account("catalog-touch-owner", [ORG]);
	const { discover } = await import("#/capabilities/search/discover");
	const { listBoard } = await import("#/capabilities/sourcing/lists");
	const { execute } = listing(await import("#/capabilities/search/execute"));
	const { catalogSchema } = await import("#/platform/db/catalog-schema");
	const task = await ingest(
		"new sourcing resume",
		{
			...draft,
			name: "清单外部合成样例",
			contacts: { phone: "", email: "", wechat: "" },
		},
		PUBLIC_RANGE,
		actor,
	);
	if (task.status === "review")
		await api.decideImport(actor, task.id, { action: "new" });
	const external = (await state(task.id)).person_id;
	assert.ok(external);
	const employee = "SYNTHETIC-LIST-EMPLOYEE";
	await seed([{ personId: employee, name: "清单内部合成样例", segments: [] }]);
	for (const person of [external, employee])
		await pool.query(
			"insert into person_touch(person_id,author_id,intent,notes) values($1,$2,'开放可聊','  合成出海需求  ')",
			[person, actor],
		);
	await pool.query(
		"insert into search_turn(id,root_turn_id,owner_id,spec) values('touch-root','touch-root',$1,$2)",
		[actor, { conditions: [] }],
	);
	await pool.query(
		"update auth_user set external_pool_access='read' where id=$1",
		[actor],
	);
	const query = {
		conditions: [
			written({
				id: "notes",
				mode: "must",
				from: "person",
				label: "沟通提到出海",
				where:
					"exists(select 1 from touch t where t.person_id=p.person_id and t.notes ilike :v)",
				params: { v: "%合成出海需求%" },
			}),
		],
	};
	assert.deepEqual(
		(await execute(query, "touch-root")).results.map((r) => r.person.personId),
		[external],
	);
	const read = () =>
		withReadSnapshot({ account: actor }, (c) =>
			c.query(
				`select notes,touched_at::text from "${catalogSchema()}".touch where person_id=any($1)`,
				[[employee, external]],
			),
		);
	assert.deepEqual(
		(await read()).rows.map((r) => r.notes),
		["合成出海需求"],
	);
	await pool.query(
		"insert into person_touch(person_id,intent,notes,recorded_day) values($1,'开放可聊','  ','2026-01-01')",
		[external],
	);
	const blank = (await read()).rows.find((r) => r.notes === null);
	assert.equal(blank?.touched_at, "2026-01-01");
	const overview = await discover({ account: actor }, {});
	assert.ok(
		overview.kind === "overview" &&
			overview.relations.some((r) => r.name === "touch" && r.rows > 0),
	);
	const values = await discover(
		{ account: actor },
		{ relation: "touch", column: "intent" },
	);
	assert.ok(
		values.kind === "values" &&
			values.values.some((v) => v.name === "开放可聊"),
	);
	const { list } = await changeList(actor, {
		kind: "create_list",
		name: "混合清单",
		root: null,
		members: [{ personId: external }, { personId: employee }],
	});
	assert.equal((await listBoard(actor, list, { q: "" }, 1))?.list.members, 2);
	await changeList(actor, {
		kind: "list_remove_member",
		listId: list,
		personId: external,
	});
	assert.equal((await visibleSources(actor, external)).length, 1);
	assert.equal((await visibleTouches(actor, external)).length, 2);
	await changeList(actor, {
		kind: "list_add_people",
		listId: list,
		people: [external],
	});
	await pool.query(
		"update auth_user set external_pool_access='none' where id=$1",
		[actor],
	);
	assert.equal((await read()).rowCount, 0);
	assert.deepEqual((await execute(query, "touch-root")).results, []);
	assert.equal((await listBoard(actor, list, { q: "" }, 1))?.list.members, 1);
	assert.deepEqual(
		(await listBoard(actor, list, { q: "" }, 1))?.table.rows.map(
			(r) => r.personId,
		),
		[employee],
	);
	assert.equal(
		(
			await changeList(actor, {
				kind: "list_add_people",
				listId: list,
				people: [external],
			})
		).skipped,
		1,
	);
});

test("读到一半服务要退出：这一份不算失败，也不发布，下一轮接着读", async () => {
	const { abortHeldRuns } = await import("#/platform/db/run");
	const id = await api.uploadResume(
		OWNER,
		PUBLIC_RANGE,
		"合成中断.pdf",
		pdf("interrupted import"),
	);
	const outcome = await api.processNextResume({
		version: () => "synthetic-hanging",
		parse: (_pdf, _asOf, signal) =>
			new Promise((_, reject) => {
				signal.addEventListener("abort", () => reject(signal.reason));
				void abortHeldRuns();
			}),
	});
	assert.equal(outcome, "stopped");
	assert.equal((await state(id)).status, "processing");
	const { rows } = await pool.query(
		"select status, error from run where kind='resume_import' and subject_id=$1",
		[id],
	);
	assert.deepEqual(rows, [{ status: "stopped", error: null }]);
	answerResume({ ...draft, name: "合成接着读" });
	await api.processNextResume(resumeParser);
	assert.equal((await state(id)).draft.name, "合成接着读");
});

test("还有在读的简历按账号判断，不分可见范围，独立于当前搜索", async () => {
	const otherAccount = "synthetic-other-import-owner";
	await pool.query(
		"insert into auth_user(id,name,email,username) values($1,$1,$2,$1)",
		[otherAccount, `${otherAccount}@example.invalid`],
	);
	const queuedId = "hidden-synthetic-import";
	await pool.query(
		`insert into resume_import(id,owner_id,visibility,org_path,filename,status)
			values($1,$2,'public',null,'合成后台任务.pdf','queued'),
				('synthetic-other-owner',$3,'public',null,'别人的合成简历.pdf','processing'),
				('synthetic-org-import',$2,'org',$4,'仅组织可见的合成简历.pdf','queued')`,
		[queuedId, OWNER, otherAccount, `${ORG}>乙`],
	);
	const read = async () => {
		const board = await candidateBoard(OWNER, {
			tab: "imports",
			page: 2,
			q: "手动核对",
		});
		assert.equal(board.list.tab, "imports");
		return board.list;
	};
	const waiting = await read();
	assert.equal(waiting.table.total, 0);
	assert.equal(waiting.hasActiveImports, true);
	await pool.query(
		"update resume_import set status='failed',message='可手动核对' where id=$1",
		[queuedId],
	);
	assert.equal((await read()).hasActiveImports, true);
	await pool.query(
		"update resume_import set status='failed' where id='synthetic-org-import'",
	);
	const completed = await read();
	assert.equal(completed.hasActiveImports, false);
	assert.deepEqual(
		completed.table.rows.map((row) => row.id),
		[queuedId],
	);
});

test("重复简历附带联系记录入库时，同事务补记 workspace-op 审计", async () => {
	const resume: Resume = {
		...draft,
		name: "合成重复联系审计",
		contacts: {
			phone: "15500000099",
			email: "dup-touch@example.invalid",
			wechat: "",
		},
	};
	const first = await ingest("duplicate touch audit pdf", resume);
	assert.equal(first.status, "added");
	assert.ok(first.person_id);
	const personId: string = first.person_id;
	const before = (
		await pool.query<{ n: number }>(
			"select count(*)::int as n from audit_event where user_id=$1 and action='workspace-op' and $2=any(person_ids)",
			[OWNER, personId],
		)
	).rows[0]?.n;
	const repeatId = await api.uploadResume(
		OWNER,
		PUBLIC_RANGE,
		"重复原件带联系.pdf",
		pdf("duplicate touch audit pdf"),
		{ touched: "2025-03-01", notes: "重复上传附带的沟通记录" },
	);
	assert.equal(await api.processNextResume(resumeParser), "processed");
	const repeated = await state(repeatId);
	assert.equal(repeated.status, "duplicate");
	assert.equal(repeated.person_id, personId);
	const touches = await visibleTouches(OWNER, personId);
	assert.ok(
		touches.some((t) => t.touch.notes === "重复上传附带的沟通记录"),
		"联系记录已落盘",
	);
	const after = (
		await pool.query<{ text: string | null; channel: string | null }>(
			"select text, channel from audit_event where user_id=$1 and action='workspace-op' and $2=any(person_ids) order by id",
			[OWNER, personId],
		)
	).rows;
	assert.equal(after.length, (before ?? 0) + 1);
	assert.deepEqual(after.at(-1), { text: "登记联系 1 人", channel: "ui" });
});

test("租约过期被另一 run 接管后，旧 run 的成功发布与失败回写均被 finishRun 拦截", async () => {
	// 场景 1：旧实例解析变慢，租约过期后新实例接管并发布；旧实例随后返回结果，不得重复建人、写联系或改状态。
	const taskA = await api.uploadResume(
		OWNER,
		PUBLIC_RANGE,
		"脑裂成功.pdf",
		pdf("split-brain success pdf"),
		{ touched: "2025-03-02", notes: "脑裂防重联系" },
	);
	const reachedA = Promise.withResolvers<void>();
	const releaseA = Promise.withResolvers<void>();
	const staleResume: Resume = {
		...draft,
		name: "旧实例不该入库",
		contacts: { phone: "", email: "", wechat: "" },
	};
	const freshResume: Resume = {
		...draft,
		name: "新实例成功入库",
		contacts: { phone: "", email: "", wechat: "" },
	};
	const worker1 = api.processNextResume({
		version: () => "split-brain-v1",
		parse: async () => {
			reachedA.resolve();
			await releaseA.promise;
			return staleResume;
		},
	});
	await reachedA.promise;
	await pool.query(
		"update run set lease_until = now() - interval '1 second' where kind='resume_import' and subject_id=$1",
		[taskA],
	);
	const worker2Outcome = await api.processNextResume({
		version: () => "split-brain-v2",
		parse: async () => freshResume,
	});
	assert.equal(worker2Outcome, "published");
	const afterTakeover = await state(taskA);
	assert.equal(afterTakeover.status, "added");
	assert.ok(afterTakeover.person_id);
	const winnerPerson: string = afterTakeover.person_id;
	releaseA.resolve();
	assert.equal(await worker1, "processed");
	assert.equal((await state(taskA)).status, "added");
	assert.equal((await state(taskA)).person_id, winnerPerson);
	assert.equal((await visibleTouches(OWNER, winnerPerson)).length, 1);
	assert.equal(
		(
			await pool.query(
				"select 1 from profile_source where name='旧实例不该入库'",
			)
		).rowCount,
		0,
		"旧实例不得建人或写资料",
	);

	// 场景 2：旧实例租约过期后，新实例接管并正在处理；旧实例此时抛错，不得把新实例的任务覆写成 failed。
	const taskB = await api.uploadResume(
		OWNER,
		PUBLIC_RANGE,
		"脑裂失败.pdf",
		pdf("split-brain failure pdf"),
	);
	const reachedB1 = Promise.withResolvers<void>();
	const releaseB1 = Promise.withResolvers<void>();
	const reachedB2 = Promise.withResolvers<void>();
	const releaseB2 = Promise.withResolvers<void>();
	const originalError = console.error;
	console.error = () => {};
	try {
		const failingWorker = api.processNextResume({
			version: () => "split-brain-fail-v1",
			parse: async () => {
				reachedB1.resolve();
				await releaseB1.promise;
				throw new Error("旧实例延迟异常");
			},
		});
		await reachedB1.promise;
		await pool.query(
			"update run set lease_until = now() - interval '1 second' where kind='resume_import' and subject_id=$1",
			[taskB],
		);
		const takingWorker = api.processNextResume({
			version: () => "split-brain-fail-v2",
			parse: async () => {
				reachedB2.resolve();
				await releaseB2.promise;
				return {
					...draft,
					name: "接管后正常完成",
					contacts: { phone: "", email: "", wechat: "" },
				};
			},
		});
		await reachedB2.promise;
		releaseB1.resolve();
		assert.equal(await failingWorker, "processed");
		assert.equal(
			(await state(taskB)).status,
			"processing",
			"旧实例失败回写不得把新实例的 processing 覆盖成 failed",
		);
		releaseB2.resolve();
		assert.equal(await takingWorker, "published");
		assert.equal((await state(taskB)).status, "added");
	} finally {
		console.error = originalError;
	}
});
