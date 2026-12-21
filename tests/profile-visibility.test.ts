import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { recruitingBatch } from "#/capabilities/ingestion/recruiting-contract";
import type { Resume } from "#/kernel/resume";
import { type ProfileRange, PUBLIC_RANGE } from "#/kernel/visibility";
import { contactKeys } from "#/platform/db/identity-keys";
import { answerResume, OWNER, setup } from "./fixture";
import {
	seedRecruitingScope,
	TECH_ORG,
	USER_OTHER,
	USER_TECH,
} from "./recruiting-fixture";
import { pdf } from "./synthetic-pdf";

const stop = await setup();
const dir = await mkdtemp(join(tmpdir(), "talent-range-"));
process.env.TALENT_FILES_DIR = dir;
after(async () => {
	await stop();
	await rm(dir, { recursive: true, force: true });
});

const { pool } = await import("#/platform/db");
const { catalogSchema } = await import("#/platform/db/catalog-schema");
const { withReadSnapshot } = await import("#/platform/db/snapshot");
const { importRecruitingBatch } = await import(
	"#/capabilities/ingestion/recruiting-import"
);
const { personDetail } = await import("#/capabilities/people/data");
const { removeSource } = await import("#/capabilities/pool/candidates");
const { runCommand } = await import("#/capabilities/executor");
const { actorOf } = await import("#/platform/auth/access");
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
const api = await import("#/capabilities/pool/talent-import");
const { resumeParser } = await import("#/agents/ingestion/resume-parser");

const PEER = "range-peer";

before(async () => {
	await seedRecruitingScope(pool);
	await pool.query(
		"insert into auth_user(id,name,email,username,external_pool_access) values($1,'同组顾问','peer@test.invalid','range_peer','operate')",
		[PEER],
	);
	await pool.query(
		"insert into account_scope(user_id,org_path) values($1,'示例科技')",
		[PEER],
	);
});

async function upload(
	token: string,
	resume: Resume,
	range: ProfileRange = PUBLIC_RANGE,
) {
	answerResume(resume);
	const id = await api.uploadResume(OWNER, range, "合成.pdf", pdf(token));
	await api.processNextResume(resumeParser);
	return (
		await pool.query<{ id: string; status: string; person_id: string }>(
			"select id,status,person_id from resume_import where id=$1",
			[id],
		)
	).rows[0];
}

const identityKeys = (contacts: { phone: string; email: string }) =>
	contactKeys(contacts)
		.map((k) => `${k.kind}:${k.value}`)
		.sort();

async function readAs(account: string, personId: string) {
	const cat = catalogSchema();
	const rows = (sql: string) =>
		withReadSnapshot({ account }, async (c) =>
			(await c.query(sql, [personId])).rows
				.map((r) => String(Object.values(r)[0]))
				.sort(),
		);
	return {
		sources: await rows(
			"select coalesce(org_path,visibility) from profile_source where person_id=$1",
		),
		identities: await rows(
			"select kind||':'||value from person_identity where person_id=$1 and kind in ('phone','email')",
		),
		stages: await rows(
			"select school from person_education where person_id=$1",
		),
		schools: await rows(
			`select school from "${cat}".education where person_id=$1`,
		),
		companies: await rows(
			`select company from "${cat}".experience where person_id=$1`,
		),
		interviews: await rows(
			"select external_id from interview_process where person_id=$1",
		),
		rounds: await rows(
			`select round_name from "${cat}".interview_round where person_id=$1`,
		),
	};
}

test("同一人有全公司可见简历和仅技术中心可见的批次：跨组织账号只看到公开部分", async () => {
	const published = await upload("range public", {
		name: "合成双范围甲",
		school: "公开大学",
		education: "本科",
		contacts: {
			phone: "13900001111",
			email: "public@example.test",
			wechat: "",
		},
		experiences: [
			{
				company: "公开科技",
				title: "后端工程师",
				start: "2016-07",
				end: "2019-06",
				description: "公开经历",
			},
		],
	});
	assert.equal(published?.status, "added");
	const personId = published.person_id;
	const imported = await importRecruitingBatch(
		recruitingBatch(
			{
				source: "range-ats",
				candidates: [
					{
						candidate_id: "RANGE-1",
						visibility: "org",
						org_path: TECH_ORG,
						name: "合成双范围甲",
						recruitment: "社招",
						education_level: "硕士",
						school: "机密学院",
						major: "计算机",
						graduation_year: 2021,
						school_tier: "",
						overseas_educated: false,
						phone: "13900001111",
						email: "tech-only@example.test",
						wechat: "tech_only",
					},
				],
				educations: [
					{
						candidate_id: "RANGE-1",
						school: "机密学院",
						major: "计算机",
						education_level: "硕士",
						school_tier: "",
						overseas_educated: false,
						start_date: "2019-09",
						end_date: "2021-06",
						graduation_year: 2021,
					},
				],
				experiences: [
					{
						candidate_id: "RANGE-1",
						type: "work",
						company: "机密科技",
						title: "算法负责人",
						start_date: "2021-07",
						end_date: "2025-06",
						description: "机密经历",
					},
				],
				interviews: [
					{
						process_id: "RANGE-PROC-1",
						candidate_id: "RANGE-1",
						recruitment: "社招",
						job_title: "算法专家",
						job_seq_l1: "技术",
						job_seq_l2: "算法",
						target_level: "P7",
						applied_at: "2025-03-01",
						ended_at: "2025-03-20",
						outcome: "未通过",
						outcome_reason: "定级不符",
						overall_score: "3.5/5",
						evaluation_missing: false,
					},
				],
				interview_rounds: [
					{
						process_id: "RANGE-PROC-1",
						round_no: 1,
						round_name: "技术面",
						interviewed_at: "2025-03-10",
						result: "未通过",
						round_score: "3.5/5",
						dimension_scores: { 算法深度: 3.5 },
						comment: "机密面评",
						strengths: "",
						weaknesses: "",
						risks: "",
					},
				],
			},
			"2026-01-15",
		),
		{ actorId: OWNER },
	);
	assert.equal(imported.people.get("RANGE-1"), personId);

	const publicContacts = { phone: "13900001111", email: "public@example.test" };
	const tech = await readAs(USER_TECH, personId);
	assert.deepEqual(tech.sources, ["public", TECH_ORG]);
	assert.deepEqual(
		tech.identities,
		[
			...identityKeys(publicContacts),
			...identityKeys({ ...publicContacts, email: "tech-only@example.test" }),
		].sort(),
	);
	assert.deepEqual(tech.stages, ["机密学院"]);
	assert.deepEqual(tech.schools, ["公开大学", "机密学院"]);
	assert.deepEqual(tech.companies, ["公开科技", "机密科技"]);
	assert.deepEqual(tech.interviews, ["range-ats:RANGE-PROC-1"]);
	assert.deepEqual(tech.rounds, ["技术面"]);

	const other = await readAs(USER_OTHER, personId);
	assert.deepEqual(other.sources, ["public"]);
	assert.deepEqual(other.identities, identityKeys(publicContacts));
	assert.deepEqual(other.stages, []);
	assert.deepEqual(other.schools, ["公开大学"]);
	assert.deepEqual(other.companies, ["公开科技"]);
	assert.deepEqual(other.interviews, []);
	assert.deepEqual(other.rounds, []);

	const detail = await personDetail({ account: USER_OTHER }, personId);
	assert.ok(detail);
	assert.deepEqual(
		detail.sources.map((s) => [s.visibility, s.contacts]),
		[
			[
				"public",
				{ phone: "13900001111", email: "public@example.test", wechat: "" },
			],
		],
	);
	assert.deepEqual(
		detail.educations.map((e) => e.school),
		["公开大学"],
	);
	assert.deepEqual(
		detail.timeline.map((e) => e.company),
		["公开科技"],
	);
	assert.deepEqual(detail.interviews, []);
	assert.doesNotMatch(JSON.stringify(detail), /机密|tech-only|tech_only/);
});

test("同一可见范围删除最新一版后恢复上一版；别人上传的不能删；删掉最后一份清理档案", async () => {
	const v1 = await upload("range v1", {
		name: "合成换版乙",
		school: "旧版大学",
		education: "本科",
		contacts: { phone: "13900002222", email: "v1@example.test", wechat: "" },
		experiences: [
			{
				company: "旧版公司",
				title: "工程师",
				start: "2018-07",
				end: "2021-06",
				description: "旧版经历",
			},
		],
	});
	assert.equal(v1?.status, "added");
	const personId = v1.person_id;
	const v2 = await upload("range v2", {
		name: "合成换版乙",
		school: "新版大学",
		education: "硕士",
		contacts: { phone: "13900002222", email: "v2@example.test", wechat: "" },
		experiences: [
			{
				company: "新版公司",
				title: "高级工程师",
				start: "2021-07",
				end: "至今",
				description: "新版经历",
			},
		],
	});
	assert.ok(v2);
	if (v2.status === "review")
		await api.decideImport(OWNER, v2.id, { action: "link", personId });
	const state = () =>
		withReadSnapshot({ account: OWNER }, async (c) => ({
			school: (
				await c.query("select school from person_card where person_id=$1", [
					personId,
				])
			).rows[0]?.school,
			companies: (
				await c.query(
					"select company from experience where person_id=$1 order by company",
					[personId],
				)
			).rows.map((r) => r.company),
			identities: (
				await c.query(
					"select kind||':'||value as key from person_identity where person_id=$1",
					[personId],
				)
			).rows
				.map((r) => r.key)
				.sort(),
		}));
	assert.deepEqual(await state(), {
		school: "新版大学",
		companies: ["新版公司"],
		identities: identityKeys({
			phone: "13900002222",
			email: "v2@example.test",
		}),
	});
	const [latest, previous] =
		(await personDetail({ account: OWNER }, personId))?.sources ?? [];
	assert.ok(latest?.latest && previous && !previous.latest);

	await assert.rejects(
		removeSource(PEER, latest.id),
		/只有上传这份资料的人或管理员可以删除/,
	);
	await assert.rejects(removeSource(USER_TECH, latest.id), /维护权限/);
	assert.deepEqual(await removeSource(OWNER, latest.id), {
		removedPerson: false,
		needsDerive: true,
	});
	assert.deepEqual(await state(), {
		school: "旧版大学",
		companies: ["旧版公司"],
		identities: identityKeys({
			phone: "13900002222",
			email: "v1@example.test",
		}),
	});

	await runCommand(ownerActor, "ui", {
		kind: "delete_source",
		sourceId: previous.id,
	});
	assert.equal(await personDetail({ account: OWNER }, personId), null);
	const leftovers = await pool.query<{ n: number }>(
		`select (select count(*) from experience where person_id=$1)
			+ (select count(*) from person_identity where person_id=$1)
			+ (select count(*) from person_education where person_id=$1)
			+ (select count(*) from phrase p where not exists(select from experience_phrase ep where ep.phrase_id=p.id))
			as n`,
		[personId],
	);
	assert.equal(Number(leftovers.rows[0]?.n), 0);
	const audits = await pool.query(
		"select user_id,channel from audit_event where action='talent-remove' and $1=any(person_ids)",
		[personId],
	);
	assert.deepEqual(
		audits.rows,
		[{ user_id: OWNER, channel: "ui" }],
		"页面上的删除和业务改动一起记进审计",
	);
});

test("删除旧版不改变当前经历，不需要再解析", async () => {
	const base = {
		name: "合成旧版戊",
		school: "旧版戊大学",
		education: "本科" as const,
		contacts: { phone: "13900005555", email: "", wechat: "" },
	};
	const v1 = await upload("old version v1", {
		...base,
		experiences: [
			{
				company: "戊甲公司",
				title: "工程师",
				start: "2017-07",
				end: "2020-06",
				description: "旧版经历",
			},
		],
	});
	assert.equal(v1?.status, "added");
	const personId = v1.person_id;
	const v2 = await upload("old version v2", {
		...base,
		experiences: [
			{
				company: "戊乙公司",
				title: "高级工程师",
				start: "2020-07",
				end: "至今",
				description: "新版经历",
			},
		],
	});
	assert.ok(v2);
	if (v2.status === "review")
		await api.decideImport(OWNER, v2.id, { action: "link", personId });
	const previous = (await personDetail({ account: OWNER }, personId))
		?.sources[1];
	assert.ok(previous && !previous.latest);
	assert.deepEqual(await removeSource(OWNER, previous.id), {
		removedPerson: false,
		needsDerive: false,
	});
	assert.deepEqual((await readAs(OWNER, personId)).companies, ["戊乙公司"]);
});

test("同一份原件换到另一可见范围上传时复用的是文件本身的解析结果，不带入原范围合并来的联系方式", async () => {
	const tech: ProfileRange = { visibility: "org", orgPath: TECH_ORG };
	const privatePhone = "13900004444";
	const base = {
		name: "合成跨范围丁",
		school: "跨范围大学",
		education: "本科" as const,
		experiences: [
			{
				company: "跨范围科技",
				title: "工程师",
				start: "2019-07",
				end: "至今",
				description: "跨范围经历",
			},
		],
	};
	const v1 = await upload(
		"cross range v1",
		{ ...base, contacts: { phone: privatePhone, email: "", wechat: "" } },
		tech,
	);
	assert.equal(v1?.status, "added");
	const personId = v1.person_id;
	const withoutPhone = {
		...base,
		contacts: { phone: "", email: "cross@example.test", wechat: "" },
	};
	const v2 = await upload("cross range v2", withoutPhone, tech);
	assert.ok(v2);
	if (v2.status === "review")
		await api.decideImport(OWNER, v2.id, { action: "link", personId });
	const phones = async (visibility: string) =>
		(
			await pool.query<{ phone: string }>(
				`select contacts->>'phone' as phone from profile_source
				 where person_id=$1 and visibility=$2 order by captured_at desc,seq desc`,
				[personId, visibility],
			)
		).rows.map((r) => r.phone);
	assert.deepEqual(await phones("org"), [privatePhone, privatePhone]);

	const trace = answerResume({
		...withoutPhone,
		contacts: { phone: "13900000000", email: "", wechat: "" },
	});
	const task = await api.uploadResume(
		OWNER,
		PUBLIC_RANGE,
		"合成.pdf",
		pdf("cross range v2"),
	);
	await api.processNextResume(resumeParser);
	assert.deepEqual(
		trace.tools,
		[],
		"同一份文件已经解析过，换范围不再读一遍模型",
	);
	const republished = await pool.query<{ status: string }>(
		"select status from resume_import where id=$1",
		[task],
	);
	if (republished.rows[0]?.status === "review")
		await api.decideImport(OWNER, task, { action: "link", personId });
	assert.deepEqual(await phones("public"), [""]);
	const publicIdentities = await pool.query<{ key: string }>(
		"select i.kind||':'||i.value as key from person_identity i join profile_source s on s.id=i.source_id where i.person_id=$1 and s.visibility='public' and i.kind in ('phone','email')",
		[personId],
	);
	assert.deepEqual(
		publicIdentities.rows.map((r) => r.key),
		identityKeys(withoutPhone.contacts),
	);
	const other = await personDetail({ account: USER_OTHER }, personId);
	assert.deepEqual(
		other?.sources.map((s) => s.visibility),
		["public"],
	);
	assert.doesNotMatch(JSON.stringify(other), new RegExp(privatePhone));
});

test("批量导入按人和可见范围幂等，指定组织必须写明且在本人数据范围内", async () => {
	const candidate = {
		candidate_id: "RANGE-2",
		name: "合成幂等丙",
		recruitment: "社招",
		education_level: "本科",
		school: "幂等大学",
		major: "软件工程",
		graduation_year: 2020,
		school_tier: "",
		overseas_educated: false,
		phone: "13900003333",
		email: "",
		wechat: "",
	};
	const batch = (range: { visibility?: string; org_path?: string }) =>
		recruitingBatch(
			{ source: "range-idem", candidates: [{ ...candidate, ...range }] },
			"2026-01-15",
		);
	assert.throws(
		() => batch({ visibility: "org" }),
		/candidates 第 1 行.*请选择可见组织/,
	);
	assert.throws(
		() => batch({ visibility: "public", org_path: TECH_ORG }),
		/全公司可见的资料不能指定组织/,
	);
	const techOperator = "range-tech-operator";
	await pool.query(
		"insert into auth_user(id,name,email,username,external_pool_access) values($1,'技术顾问','tech-op@test.invalid','range_tech_op','operate')",
		[techOperator],
	);
	await pool.query(
		"insert into account_scope(user_id,org_path) values($1,$2)",
		[techOperator, TECH_ORG],
	);
	const count = async () =>
		Number(
			(await pool.query("select count(*) as n from profile_source")).rows[0]?.n,
		);
	const before = await count();
	await assert.rejects(
		importRecruitingBatch(
			batch({ visibility: "org", org_path: "示例科技>产品中心" }),
			{ actorId: techOperator },
		),
		/请选择权限范围内的组织/,
	);
	assert.equal(await count(), before);

	const pub = await importRecruitingBatch(batch({}), { actorId: OWNER });
	const personId = pub.people.get("RANGE-2");
	assert.ok(personId);
	const tech = await importRecruitingBatch(
		batch({ visibility: "org", org_path: TECH_ORG }),
		{ actorId: techOperator },
	);
	assert.equal(tech.people.get("RANGE-2"), personId);
	const again = await importRecruitingBatch(
		batch({ visibility: "org", org_path: TECH_ORG }),
		{ actorId: techOperator },
	);
	assert.equal(again.created, 0);
	assert.equal(again.people.get("RANGE-2"), personId);
	const ranges = await pool.query(
		"select visibility,org_path from profile_source where person_id=$1 order by visibility desc",
		[personId],
	);
	assert.deepEqual(ranges.rows, [
		{ visibility: "public", org_path: null },
		{ visibility: "org", org_path: TECH_ORG },
	]);
	const candidateIds = await pool.query(
		"select s.visibility,s.org_path,i.value from person_identity i join profile_source s on s.id=i.source_id where i.person_id=$1 and i.kind='candidate_id' order by s.visibility desc",
		[personId],
	);
	assert.deepEqual(candidateIds.rows, [
		{ visibility: "public", org_path: null, value: "range-idem:RANGE-2" },
		{ visibility: "org", org_path: TECH_ORG, value: "range-idem:RANGE-2" },
	]);
});
