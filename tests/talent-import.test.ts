import assert from "node:assert/strict";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import type { Resume } from "#/ingestion/resume";
import {
	answerChat,
	answerResume,
	ORG,
	OWNER,
	openSearch,
	seed,
	setup,
} from "./fixture";

const stop = await setup({ corpusWriter: true });
const dir = await mkdtemp(join(tmpdir(), "talent-pdf-"));
process.env.TALENT_FILES_DIR = dir;
after(async () => {
	await stop();
	await rm(dir, { recursive: true, force: true });
});
const { pool } = await import("#/db");
const { search } = await import("#/search/search");
const { withReadSnapshot } = await import("#/db/snapshot");
const api = await import("#/server/talent-import");
const touchStore = await import("#/server/person-touches");
const pools = await import("#/server/talent-pools");
const originals = await import("#/server/resume-files");
const { runTask } = await import("#/server/tasks");
const { files } = await import("#/storage/files");

const visibleSources = (user: string, person: string) =>
	withReadSnapshot({ account: user }, (c) =>
		originals.sourcesFor(drizzle(c), person),
	);
const visibleTouches = (user: string, person: string) =>
	withReadSnapshot({ account: user }, (c) =>
		touchStore.touchesFor(drizzle(c), person),
	);

function pdf(text: string | string[], imageOnly = false) {
	const pages = typeof text === "string" ? [text] : text;
	const kids = pages.map((_, i) => `${4 + i * 2} 0 R`).join(" ");
	const objects = [
		"<< /Type /Catalog /Pages 2 0 R >>",
		`<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`,
		"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
		...pages.flatMap((value, i) => {
			const stream = imageOnly
				? "q 200 0 0 200 50 50 cm BI /W 1 /H 1 /CS /RGB /BPC 8 /F /AHx ID ff0000> EI Q"
				: `BT /F1 12 Tf 72 720 Td (${value}) Tj ET`;
			return [
				`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`,
				`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
			];
		}),
	];
	let buffer = "%PDF-1.4\n";
	const offsets = [0];
	for (const [i, o] of objects.entries()) {
		offsets.push(buffer.length);
		buffer += `${i + 1} 0 obj\n${o}\nendobj\n`;
	}
	const xref = buffer.length;
	buffer += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets
		.slice(1)
		.map((n) => `${String(n).padStart(10, "0")} 00000 n \n`)
		.join(
			"",
		)}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
	return new TextEncoder().encode(buffer);
}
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
	target = "external",
	actor = OWNER,
) {
	answerResume(data);
	const id = await api.uploadResume(actor, target, "合成.pdf", pdf(token));
	await api.processNextResume();
	return state(id);
}
test("离线 Agent 自选文字或图像工具，PNG 进入标准 user 消息且各页均需观察", async () => {
	const { openResumePdf } = await import("#/ingestion/pdf");
	const { parseResume } = await import("#/ingestion/parser");
	for (const [imageOnly, imageFirst] of [
		[false, false],
		[true, false],
		[true, true],
	] as const) {
		const document = await openResumePdf(pdf("Synthetic text", imageOnly));
		const trace = answerResume(draft, imageFirst);
		try {
			const out = await parseResume(document, "2025-04-07");
			assert.equal(out.name, draft.name);
			assert.deepEqual(trace.tools, [
				...(imageFirst ? [] : ["read_page_text"]),
				...(imageOnly ? ["view_page_image"] : []),
				"submit_resume",
				"submit_resume",
			]);
			assert.equal(trace.images.length, Number(imageOnly));
			if (imageOnly) {
				const png = trace.images[0] ?? "";
				assert.ok(png.startsWith("data:image/png;base64,"));
				assert.deepEqual(
					Buffer.from(png.split(",")[1] ?? "", "base64"),
					await document.renderPagePng(1),
				);
			}
		} finally {
			await document.close();
		}
	}
	const document = await openResumePdf(
		pdf(["synthetic first", "synthetic second"]),
	);
	const trace = answerResume(draft);
	try {
		assert.equal((await parseResume(document, "2025-04-07")).name, draft.name);
		assert.deepEqual(trace.tools, [
			"read_page_text",
			"submit_resume",
			"read_page_text",
			"submit_resume",
			"submit_resume",
		]);
	} finally {
		await document.close();
	}
});
test("日期保留原始粒度、未知日期和未来起始日需核对", async () => {
	const { periods, sanitized } = await import("#/ingestion/resume");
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
	const { sanitized } = await import("#/ingestion/resume");
	const description =
		"微信支付对账，维护电子邮箱系统；电话客服培训。微信 wx_hidden42，训练排班模型。微信号wxid_private123；电子邮箱：hidden@example.invalid";
	const [job] = sanitized({
		...draft,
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
	await pools.ensureDefaultPool();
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
	await pools.ensureDefaultPool();
	await pool.query(
		"insert into auth_user(id,name,email,username) values ('limited','合成','limited@example.invalid','limited')",
	);
	await pool.query("insert into account_scope values('limited',$1)", [
		`${ORG}>甲`,
	]);
	await pool.query(
		"insert into talent_pool(id,name,visibility,org_path) values('nested','合成受限池','org',$1)",
		[`${ORG}>乙>一组`],
	);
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
		"insert into person_identity(kind,value,person_id) values('emp_id','synthetic-staff','internal-test')",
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
	const hit = await search(
		{ conditions: [{ about: "experience", mode: "must", what: ["星图平台"] }] },
		null,
		{ talentType: ["外部候选人"], pool: ["外部人才池"] },
	);
	assert.equal(hit.total, 1);
	assert.equal(hit.results[0]?.person.personId, first.person_id);
	assert.equal(hit.results[0]?.person.touchIntent, "未触达");
	const { probe } = await import("#/search/execute");
	const root = await openSearch();
	const query = {
		conditions: [
			{
				id: "both",
				label: "岗位经历",
				from: "experience",
				mode: "must",
				where: "true",
				seek: { criterion: "岗位经历", patterns: [] },
			},
		],
	} satisfies import("#/search/query").Query;
	const mixed = await probe(query, root);
	const firstTwo = mixed.unconfirmed.slice(0, 2).map((c) => c.experienceId);
	const types = await withReadSnapshot({ account: OWNER }, (c) =>
		c.query(
			"select distinct c.talent_type from experience e join person_card c using(person_id) where e.id=any($1)",
			[firstTwo],
		),
	);
	assert.equal(types.rowCount, 2);
	const { criterionKey, SEGMENT_CONTENT } = await import("#/search/verdict");
	await drizzle(pool).execute(sql`
		insert into experience_verdict(root_turn_id,criterion_key,content,fits)
		select ${root},${criterionKey("岗位经历")},${SEGMENT_CONTENT},true
		from experience e where id=${firstTwo[0]}`);

	const remaining = await probe(query, root);
	assert.equal(remaining.unconfirmed[0]?.experienceId, firstTwo[1]);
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
	assert.ok(
		(await api.reviewImport(OWNER, other.id)).candidates.some(
			(c) => c.personId === first.person_id,
		),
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
	await touchStore.addTouch("limited", "internal-test", {
		touched: null,
		intent: "积极看机会",
		notes: "",
	});
	await assert.rejects(
		touchStore.addTouch(OWNER, "internal-test", {
			touched: null,
			notes: "联系",
		}),
	);
	const employeeHistory = await visibleTouches(OWNER, "internal-test");
	assert.equal(employeeHistory.length, 1);
	assert.equal(employeeHistory[0]?.canEdit, false);
	const employeeCard = await withReadSnapshot({ account: OWNER }, (c) =>
		c.query(
			"select touch_intent,last_touched_at,next_follow_up_at from person_card where person_id='internal-test'",
		),
	);
	assert.deepEqual(employeeCard.rows, [
		{ touch_intent: "", last_touched_at: null, next_follow_up_at: null },
	]);
	assert.equal(scoped.card.emp_id, null);
	assert.equal(scoped.card.talent_type, "外部候选人");
	assert.ok(scoped.titles.every((r) => r.title !== "HR 机密岗位"));
	const restricted = await ingest(
		"Private",
		{
			...draft,
			name: "受限人",
			contacts: { email: "", phone: "", wechat: "" },
		},
		"nested",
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
	const { canExport, personDetail } = await import("#/server/data");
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
	const visibleStamp = await withReadSnapshot(
		{ account: OWNER },
		async (c) =>
			(
				await c.query(
					"select access_key from person_card where person_id='internal-test'",
				)
			).rows[0].access_key,
	);
	assert.equal(
		await canExport({ account: OWNER }, [
			{ personId: "internal-test", accessKey: visibleStamp },
		]),
		true,
	);
	assert.equal(
		await canExport({ account: "limited" }, [
			{ personId: "internal-test", accessKey: visibleStamp },
		]),
		false,
	);
	await assert.rejects(
		api.uploadResume("limited", "nested", "合成.pdf", pdf("Unauthorized")),
	);
	const blocked = await ingest(
		"No restricted match",
		{
			...draft,
			name: "受限人",
			contacts: { phone: "", email: "", wechat: "" },
			reviewReason: "核对岗位",
		},
		"external",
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
	const sync = await runTask("sync", { trigger: "cli", wait: true });
	assert.equal(sync?.failure, null);
	assert.equal((await visibleSources("limited", first.person_id)).length, 2);
	assert.equal((await visibleSources("limited", "internal-test")).length, 1);
	await pool.query("update auth_user set role='admin' where id=$1", [OWNER]);
	await pools.setTalentPool(OWNER, {
		id: "nested",
		name: "合成受限池",
		org: null,
	});
	assert.equal(
		(await originals.resumeResponse("limited", privateFile.id, false)).status,
		200,
	);
	const org = (
		await pool.query(
			"select cur_dept_path from employment where cur_dept_path<>'' limit 1",
		)
	).rows[0]?.cur_dept_path;
	assert.ok(org);
	await pool.query(
		"insert into account_scope(user_id,org_path) values($1,$2) on conflict do nothing",
		[OWNER, org],
	);
	await pools.setTalentPool(OWNER, { id: "nested", name: "合成受限池", org });
	await assert.rejects(
		pools.setTalentPool("limited", {
			id: "nested",
			name: "越权调整",
			org: null,
		}),
	);
	const freshCsv = join(dir, "synthetic-csv");
	await cp("src/corpus/sources/sample", freshCsv, { recursive: true });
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
	const cross = await ingest("Synthetic resume", draft, "nested");
	assert.equal(cross.status, "duplicate");
	assert.equal(cross.person_id, first.person_id);
	const blob = (
		await pool.query(
			"select sha256 from resume_file f join profile_source s on s.resume_file_id=f.id where s.id=$1",
			[src.id],
		)
	).rows[0].sha256;
	await touchStore.addTouch("limited", first.person_id, {
		touched: null,
		notes: "跨池记录",
	});
	const sharedHistory = await visibleTouches(OWNER, first.person_id);
	await pools.removeMember(OWNER, "external", first.person_id);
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
	await pools.removeMember(OWNER, "nested", first.person_id);
	assert.equal(
		(await originals.resumeResponse(OWNER, src.id, false)).status,
		404,
	);
	await originals.collectFiles();
	await assert.rejects(files.get(blob));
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

test("归档查询按 PostgreSQL 标识符升级一次，保留参数、文字和编号", async () => {
	const id = await openSearch();
	const clause = (keys: string[]) =>
		`/* 合成 */ exists(select 1 from rating r where r.${keys[0]}=p.${keys[1]} and r.stream=:emp_id and r.value='emp_id')`;
	const condition = {
		id: "saved",
		mode: "must",
		from: "person",
		label: "工号关联",
		where: clause(['"emp_id"', "EMP_ID"]),
		params: { emp_id: "emp_id" },
	};
	const spec = { query: { conditions: [condition] } };
	await pool.query("update search_turn set spec=$2 where id=$1", [id, spec]);
	const { upgradePersonQueries } = await import(
		"../scripts/upgrade-person-queries"
	);
	const { corpusTransaction } = await import("#/corpus/session");
	assert.equal(await corpusTransaction(upgradePersonQueries), 1);
	assert.equal(await corpusTransaction(upgradePersonQueries), 0);
	assert.deepEqual(
		(await pool.query("select spec from search_turn where id=$1", [id])).rows[0]
			.spec,
		{
			query: {
				conditions: [
					{ ...condition, where: clause(['"person_id"', "person_id"]) },
				],
			},
		},
	);
});

test("人工选择独立入池优先于编辑后完全相同的姓名、联系信息与经历", async () => {
	await pools.ensureDefaultPool();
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

test("同池其他账号可补传但不能移出成员，同一采集时刻按发布次序选版并保留缺失的联系方式", async () => {
	await pools.ensureDefaultPool();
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
			"external",
			`${file}.pdf`,
			pdf(file),
		);
		await pool.query(
			"update resume_import set created_at='2025-04-07T00:00:00Z' where id=$1",
			[task],
		);
		await api.processNextResume();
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
		pool.query<{ id: number; route: string; extract_content_hash: string }>(
			`select e.id,ep.route,e.extract_content_hash
			 from experience e join experience_phrase ep on ep.experience_id=e.id
			 where e.person_id=$1 and e.title=$2 order by ep.route`,
			[first.person_id, finished.title],
		);
	const { rows: initialPhrases } = await preservedPhrases();
	const segmentId = initialPhrases[0]?.id;
	assert.ok(segmentId);
	const { phraseContentSql } = await import("#/corpus/phrases");
	await pool.query(
		"delete from experience_phrase where experience_id=$1 and route='description'",
		[segmentId],
	);
	await pool.query(
		`update experience e set extract_version=null,extract_content_hash=${phraseContentSql}
		 where e.id=$1`,
		[segmentId],
	);
	const { rows: publishedPhrases } = await preservedPhrases();
	assert.deepEqual(
		publishedPhrases.map((row) => row.route),
		["title"],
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
	await assert.rejects(
		pools.removeMember(reader, "external", first.person_id),
		/录入者或管理员/,
	);
	let sources = await visibleSources(reader, first.person_id);
	assert.equal(sources.length, 2);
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
				"select c.recent_title,c.recent_company,s.filename from person_card c join profile_source s using(person_id) where c.person_id=$1 and exists(select from profile_experience pe where pe.profile_id=s.id)",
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
	const { contactKeys } = await import("#/identity/contacts");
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
	const { asReader } = await import("#/db/snapshot");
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

test("等待发布期间撤销原资料权限，下一轮从上传原件解析", async () => {
	await pools.ensureDefaultPool();
	const sourcePool = "synthetic-revoked-source";
	const actor = "synthetic-uploader";
	await pool.query(
		"insert into auth_user(id,name,email,username) values ($1,$1,'synthetic-uploader@example.invalid',$1)",
		[actor],
	);
	await pool.query("insert into talent_pool(id,name) values($1,$1)", [
		sourcePool,
	]);
	const token = "revocable pdf";
	const privateVersion = {
		...draft,
		name: "合成私有核对结果",
		contacts: { phone: "", email: "", wechat: "" },
	};
	assert.equal(
		(await ingest(token, privateVersion, sourcePool)).status,
		"added",
	);
	const id = await api.uploadResume(
		actor,
		"external",
		"合成原件.pdf",
		pdf(token),
	);
	const { acquireCorpusSession } = await import("#/corpus/session");
	const writer = await acquireCorpusSession(true);
	assert.ok(writer);
	const attempt = api.processNextResume();
	try {
		const deadline = Date.now() + 4000;
		let blocked = false;
		while (Date.now() < deadline && !blocked) {
			const { rows } = await writer.client.query<{ blocked: boolean }>(
				"select exists(select from pg_stat_activity where pg_backend_pid()=any(pg_blocking_pids(pid))) as blocked",
			);
			blocked = !!rows[0]?.blocked;
			if (!blocked) await new Promise((resolve) => setTimeout(resolve, 5));
		}
		assert.ok(blocked, "导入任务正在等待发布");
		await writer.client.query(
			"update talent_pool set visibility='org',org_path='合成受限部门' where id=$1",
			[sourcePool],
		);
	} finally {
		await writer.release();
		await attempt;
	}
	assert.equal((await state(id)).status, "queued");
	const trace = answerResume({ ...privateVersion, name: "合成原件姓名" });
	await api.processNextResume();
	const stored = await state(id);
	assert.equal(stored.status, "added");
	assert.ok(trace.tools.includes("submit_resume"));
	const result = await withReadSnapshot({ account: actor }, (c) =>
		c.query("select name from person_card where person_id=$1", [
			stored.person_id,
		]),
	);
	assert.equal(result.rows[0]?.name, "合成原件姓名");
});

test("中断后继续发布已解析的草稿，显式重试才再次解析原件", async () => {
	await pools.ensureDefaultPool();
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
		"external",
		"合成恢复.pdf",
		pdf("resume checkpoint"),
	);
	await pool.query(
		"update resume_import set status='processing',draft=$2 where id=$1",
		[task, cached],
	);
	const trace = answerResume(next);
	assert.equal(await api.processNextResume(), "published");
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
		"external",
		"合成重试.pdf",
		pdf("resume reparse"),
	);
	await pool.query(
		"update resume_import set status='failed',draft=$2 where id=$1",
		[retry, cached],
	);
	await api.decideImport(OWNER, retry, "retry");
	await api.processNextResume();
	assert.ok(trace.tools.includes("submit_resume"));
});
test("解析失败按阶段记录脱敏原因，上传者可预览失败原件，队列未启动也能唤醒", async () => {
	await pools.ensureDefaultPool();
	const { wakeIngestionJob } = await import("#/server/jobs");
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
			"external",
			"合成.pdf",
			new TextEncoder().encode("%PDF-broken"),
		);
		await api.processNextResume();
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

test("上传和核对中的接触记录随入池发布，多人共享名单与详情并按作者修改", async () => {
	const author = "touch-author",
		peer = "touch-peer",
		admin = "touch-admin",
		org = "合成接触业务组",
		poolId = "touch-pool";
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
	await pool.query(
		"insert into talent_pool(id,name,visibility,org_path) values($1,'合成协作池','org',$2)",
		[poolId, org],
	);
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
		poolId,
		"初版.pdf",
		pdf("touch initial"),
		firstTouch,
	);
	assert.equal(await api.processNextResume(), "published");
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
		poolId,
		"新版.pdf",
		pdf("touch revision"),
		originalTouch,
	);
	await api.processNextResume();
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
	assert.equal(sources.length, 2);
	assert.deepEqual(
		sources.map((s) => s.latest),
		[true, false],
	);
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
		poolId,
		"同一版.pdf",
		pdf("touch revision"),
		{ touched: null, notes: "约定稍后联系" },
	);
	assert.equal(await api.processNextResume(), "processed");
	assert.equal((await state(repeat)).status, "duplicate");
	await assert.rejects(
		api.decideImport(peer, repeat, { action: "link", personId: person }),
	);
	const details = await visibleTouches(peer, person);
	assert.equal(details.length, 4);
	const board = await pools.poolBoard(peer, {
		pool: poolId,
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
			lastTouchedAt: details[0]?.created,
			touchIntent: "已联系未明确",
			nextFollowUpAt: null,
			latestNotes: "约定稍后联系",
		},
	]);
	assert.equal(board.list.table.page, 1);
	const inbox = await pools.poolBoard(peer, {
		pool: poolId,
		tab: "imports",
		page: 1,
	});
	assert.equal(inbox.list.tab, "imports");
	assert.equal(inbox.list.table.total, 2);
	await assert.rejects(pools.removeMember(peer, poolId, person));
	await touchStore.changeTouch(admin, second.id, null);
	const { peoplePage, personDetail } = await import("#/server/data");
	const scope = { account: peer };
	const table = await peoplePage(scope, "海桥", 1);
	assert.equal(table.total, 1);
	assert.equal(table.rows[0]?.personId, person);
	const workbench = await personDetail(scope, person);
	assert.ok(workbench);
	assert.deepEqual(workbench.person.pools, ["合成协作池"]);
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
	for (const label of [
		`${job.company} · ${job.title}`,
		"人才池",
		"合成协作池",
		resume.school,
	])
		assert.ok(header.includes(label), label);
	assert.doesNotMatch(header, /招聘渠道|入职时间/);
	await pool.query("update auth_user set banned=true where id=$1", [admin]);
	await assert.rejects(touchStore.addTouch(admin, person, firstTouch));
	await assert.rejects(
		touchStore.changeTouch(admin, details[0]?.id ?? 0, null),
	);
	assert.deepEqual(await visibleTouches(admin, person), []);
	await pool.query("delete from account_scope where user_id=$1", [peer]);
	assert.deepEqual(await visibleSources(peer, person), []);
	assert.equal((await peoplePage(scope, "海桥", 1)).total, 0);
	assert.ok(
		!(
			await pools.poolBoard(peer, { pool: poolId, tab: "members", page: 1 })
		).pools.some((p) => p.id === poolId),
	);
	await assert.rejects(touchStore.addTouch(peer, person, firstTouch));
	const peerEntry = details.find(
		(t) => t.author === peer && t.touch.notes === "约定稍后联系",
	);
	assert.ok(peerEntry);
	await assert.rejects(touchStore.changeTouch(peer, peerEntry.id, null));
	await pools.removeMember(author, poolId, person);
	assert.equal(
		(await pool.query("select from person_touch where person_id=$1", [person]))
			.rowCount,
		0,
	);
});

test("最近联系分桶与求职意向按人计数，目录日期条件与名单一致", async () => {
	const school = "合成触达测试学院";
	await pools.ensureDefaultPool();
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
		query: {
			conditions: [
				{
					id: "candidate",
					from: "person" as const,
					mode: "must" as const,
					label: "合成候选人",
					params: { school },
					where: `p.school=:school and (${where})`,
				},
			],
		},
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
});

test("并发登记后，已有快照内的名片与流水仍对应同一时刻", async () => {
	await pools.ensureDefaultPool();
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
	const { personDetail } = await import("#/server/data");
	const detail = await personDetail(scope, person);
	assert.ok(detail);
	assert.equal(detail.person.touchIntent, "流程中");
	assert.equal(detail.touches.length, 1);
	assert.equal(detail.touches[0]?.touch.intent, detail.person.touchIntent);
	assert.equal(detail.touches[0]?.touch.touched, detail.person.lastTouchedAt);
	assert.equal(detail.sources.length, 1);
});

test("人才池搜索按全池过滤和分页，按字面匹配通配符并保留资料范围", async () => {
	const target = "synthetic-pool-search";
	await pool.query("insert into talent_pool(id,name) values($1,$2)", [
		target,
		"合成搜索验收池",
	]);
	const contacts = { phone: "", email: "", wechat: "" };
	const found = await ingest(
		"pool search literal",
		{ ...draft, name: "合成筛选%_成员", contacts },
		target,
	);
	await ingest(
		"pool search adjacent",
		{ ...draft, name: "合成筛选 XY 成员", contacts },
		target,
	);
	await ingest("pool search other scope", {
		...draft,
		name: "池外筛选%_样例",
		contacts,
	});
	assert.equal(found.status, "added");

	const members = await pools.poolBoard(OWNER, {
		pool: target,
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
			await pools.poolBoard(OWNER, {
				pool: target,
				q: " ",
				tab: "members",
				page: 1,
			})
		).list.table.total,
		2,
	);

	await pool.query(
		`insert into resume_import(pool_id,owner_id,filename,status,message)
		select $1,$2,'合成%_简历-'||n||'.pdf','failed','可手工核对' from generate_series(1,52) n`,
		[target, OWNER],
	);
	await pool.query(
		"insert into resume_import(pool_id,owner_id,filename,status) values('external',$1,'合成%_另一池.pdf','failed'),($2,$1,'不匹配.pdf','failed')",
		[OWNER, target],
	);
	const imports = await pools.poolBoard(OWNER, {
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

test("模块权限约束资料读取、加池、联系草稿与跨池待办", async () => {
	const actor = "workbench-operator",
		source = "workbench-source",
		target = "workbench-target";
	await pool.query(
		"insert into auth_user(id,name,email,username) values($1,$1,$2,$1)",
		[actor, `${actor}@example.invalid`],
	);
	await pool.query("insert into talent_pool(id,name) values($1,$1),($2,$2)", [
		source,
		target,
	]);
	const empty = { email: "", phone: "", wechat: "" };
	const a = await ingest(
		"workbench A",
		{ ...draft, name: "合成工作台甲", contacts: empty },
		source,
		actor,
	);
	const b = await ingest(
		"workbench B",
		{ ...draft, name: "合成工作台乙", contacts: empty },
		source,
		actor,
	);
	assert.ok(a.person_id && b.person_id);
	const person = a.person_id;
	const day = "2026-12-01";
	const basic = { pool: source, tab: "members" as const, page: 1, today: day };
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
	const added = await pools.joinPool(actor, target, [person, person]);
	assert.deepEqual(added, { added: 1, existing: 0, skipped: 0 });
	assert.equal((await pools.joinPool(actor, target, [person])).existing, 1);
	assert.equal((await visibleSources(actor, person)).length, 2);
	assert.equal(
		(
			await pools.poolBoard(actor, {
				...basic,
				pool: undefined,
				owner: "mine",
				follow: "due",
				intent: "流程中",
			})
		).list.table.total,
		1,
	);
	assert.deepEqual(
		(
			await pools.poolBoard(actor, { ...basic, sort: "follow" })
		).list.table.rows.map((row) => "personId" in row && row.personId),
		[b.person_id, person],
	);
	assert.deepEqual(
		(
			await pools.poolBoard(actor, { ...basic, sort: "recent" })
		).list.table.rows.map((row) => "personId" in row && row.personId),
		[person, b.person_id],
	);
	await pool.query(
		"insert into resume_import(pool_id,owner_id,filename,status) values($1,$2,'合成一.pdf','review'),($1,$2,'合成二.pdf','failed'),($1,$3,'合成三.pdf','failed')",
		[source, actor, OWNER],
	);
	assert.deepEqual(await pools.poolTodos(actor, day), {
		follow: 1,
		imports: 2,
	});
	assert.deepEqual(await pools.poolTodos(actor, "2026-11-30"), {
		follow: 0,
		imports: 2,
	});
	assert.equal(
		(
			await pools.poolBoard(actor, {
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
			await pools.poolBoard(actor, {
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
	assert.deepEqual(await pools.poolTodos(actor, day), {
		follow: 0,
		imports: 2,
	});
	assert.equal(
		(
			await pools.poolBoard(actor, {
				...basic,
				today: day,
				owner: "mine",
				follow: "due",
			})
		).list.table.total,
		0,
	);
	const unset = await pools.poolBoard(actor, {
		...basic,
		owner: "mine",
		follow: "unset",
	});
	assert.equal(unset.list.tab, "members");
	assert.equal(unset.list.table.rows[0]?.personId, person);
	assert.equal(unset.list.table.rows[0]?.nextFollowUpAt, null);
	const { personDetail } = await import("#/server/data");
	assert.equal(
		(await personDetail({ account: actor }, person))?.person.nextFollowUpAt,
		null,
	);
	const { assistTouch } = await import("#/server/touch-assist");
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
		assert.deepEqual(await assistTouch(actor, input), expected);
		assert.equal(requests[0]?.enable_thinking, false);
		assert.deepEqual(requests[0]?.thinking, { type: "disabled" });
		assert.deepEqual(JSON.parse(chats[0] ?? ""), {
			today: input.today,
			calendar: { nextMonday: "2026-12-07", nextMonthMiddle: "2026-12-15" },
			text: input.text,
		});
	} finally {
		reset();
		if (priorThinking === undefined) delete process.env.LLM_ENABLE_THINKING;
		else process.env.LLM_ENABLE_THINKING = priorThinking;
	}
	assert.equal((await visibleTouches(actor, person)).length, 2);
	process.env.TOUCH_ENABLE_THINKING = "true";
	const restoreThinking = answerChat((_system, _prompt, request) => {
		assert.equal(request.tool_choice, "required");
		assert.equal(request.enable_thinking, true);
		return expected;
	});
	try {
		assert.deepEqual(await assistTouch(actor, input), expected);
	} finally {
		delete process.env.TOUCH_ENABLE_THINKING;
		restoreThinking();
	}
	const invalid = answerChat(() => ({ ...expected, intent: "无效档位" }));
	try {
		await assert.rejects(assistTouch(actor, input), /有效联系记录/);
	} finally {
		invalid();
	}
	const extra = answerChat(() => ({ ...expected, extra: "合成字段" }));
	try {
		await assert.rejects(assistTouch(actor, input), /有效联系记录/);
	} finally {
		extra();
	}
	const setAccess = (v: string) =>
		pool.query("update auth_user set external_pool_access=$2 where id=$1", [
			actor,
			v,
		]);
	await setAccess("read");
	assert.equal((await visibleSources(actor, person)).length, 2);
	assert.ok((await visibleTouches(actor, person)).every((t) => !t.canEdit));
	assert.equal(await pools.poolTodos(actor), null);
	await assert.rejects(pools.poolBoard(actor, { ...basic, tab: "imports" }));
	await assert.rejects(pools.poolBoard(actor, { ...basic, pendingOnly: true }));
	await assert.rejects(touchStore.addTouch(actor, person, expected));
	await assert.rejects(pools.joinPool(actor, target, [b.person_id]));
	await assert.rejects(pools.removeMember(actor, target, person));
	await assert.rejects(assistTouch(actor, input));
	await assert.rejects(
		api.uploadResume(actor, source, "合成.pdf", pdf("blocked")),
	);
	await setAccess("none");
	await assert.rejects(pools.poolBoard(actor, basic));
	assert.deepEqual(await visibleSources(actor, person), []);
	assert.deepEqual(await visibleTouches(actor, person), []);
	assert.deepEqual(await pools.listPoolOptions(actor), []);
	assert.equal(await personDetail({ account: actor }, person), null);
	await setAccess("operate");
	await pools.removeMember(actor, source, person);
	const profile = await personDetail({ account: actor }, person);
	assert.ok(profile?.timeline.length);
	assert.deepEqual(profile.person.pools, ["workbench-target"]);
});

test("外部沟通备注可检索，个人清单混合收录并随资料授权过滤", async () => {
	const { account } = await import("./fixture");
	const actor = await account("catalog-touch-owner", [ORG]);
	const { discover } = await import("#/server/discover");
	const { changeList, listBoard } = await import("#/server/sourcing-lists");
	const { execute } = await import("#/search/execute");
	const { catalogSchema } = await import("#/db/catalog-schema");
	await pool.query(
		"insert into talent_pool(id,name) values('sourcing-pool','清单测试池')",
	);
	const task = await ingest(
		"new sourcing resume",
		{
			...draft,
			name: "清单外部合成样例",
			contacts: { phone: "", email: "", wechat: "" },
		},
		"sourcing-pool",
		actor,
	);
	if (task.status === "review")
		await api.decideImport(actor, task.id, { action: "new" });
	const external = (await state(task.id)).person_id;
	assert.ok(external);
	const employee = "SYNTHETIC-LIST-EMPLOYEE";
	await seed([{ personId: employee, name: "清单内部合成样例", segments: [] }]);
	await pool.query(
		"insert into pool_member(pool_id,person_id,added_by,contacts) values('sourcing-pool',$1,$2,'{}')",
		[employee, actor],
	);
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
			{
				id: "notes",
				mode: "must" as const,
				from: "person" as const,
				label: "沟通提到出海",
				where:
					"exists(select 1 from touch t where t.person_id=p.person_id and t.notes ilike :v)",
				params: { v: "%合成出海需求%" },
			},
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
		"insert into person_touch(person_id,intent,notes,created_at) values($1,'开放可聊','  ','2026-01-02T02:00:00+08:00')",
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
		action: "create",
		name: "混合清单",
		brief: "",
		root: null,
		people: [external, employee],
	});
	assert.equal((await listBoard(actor, list, { q: "" }, 1))?.list.members, 2);
	await changeList(actor, { action: "remove", list, person: external });
	assert.equal((await visibleSources(actor, external)).length, 1);
	assert.equal((await visibleTouches(actor, external)).length, 2);
	await changeList(actor, { action: "add", list, people: [external] });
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
		(await changeList(actor, { action: "add", list, people: [external] }))
			.skipped,
		1,
	);
});

test("还有在读的简历按账号判断，跨池，独立于当前搜索", async () => {
	const selected = "synthetic-pool-active-imports";
	const elsewhere = "synthetic-pool-other-imports";
	const otherAccount = "synthetic-other-import-owner";
	await pool.query("insert into talent_pool(id,name) values ($1,$1),($2,$2)", [
		selected,
		elsewhere,
	]);
	await pool.query(
		"insert into auth_user(id,name,email,username) values($1,$1,$2,$1)",
		[otherAccount, `${otherAccount}@example.invalid`],
	);
	const queuedId = "hidden-synthetic-import";
	await pool.query(
		`insert into resume_import(id,pool_id,owner_id,filename,status)
			values($1,$2,$3,'合成后台任务.pdf','queued'),
				('synthetic-other-owner',$2,$4,'别人的合成简历.pdf','processing'),
				('synthetic-other-pool',$5,$3,'另一个池的合成简历.pdf','queued')`,
		[queuedId, selected, OWNER, otherAccount, elsewhere],
	);
	const read = async () => {
		const board = await pools.poolBoard(OWNER, {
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
		"update resume_import set status='failed' where id='synthetic-other-pool'",
	);
	const completed = await read();
	assert.equal(completed.hasActiveImports, false);
	assert.deepEqual(
		completed.table.rows.map((row) => row.id),
		[queuedId],
	);
});
