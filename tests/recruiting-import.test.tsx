import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { recruitingBatch } from "#/corpus/recruiting-contract";
import type { Scope } from "#/db/snapshot";
import { OWNER, setup } from "./fixture";

import {
	PUBLIC_POOL,
	seedRecruitingScope,
	TECH_POOL,
	USER_COE,
	USER_OTHER,
	USER_TECH,
} from "./recruiting-fixture";

const stop = await setup({ corpusWriter: true });
after(stop);

const { pool } = await import("#/db");
const { catalogSchema } = await import("#/db/catalog-schema");
const { withReadSnapshot } = await import("#/db/snapshot");
const { importRecruitingBatch } = await import("#/corpus/recruiting-import");
const { execute, compileCondition } = await import("#/search/execute");
const { personDetail } = await import("#/server/data");
const { explainCondition } = await import("#/server/explain");
const { resumeResponse } = await import("#/server/resume-files");
const { PersonSummary } = await import("#/components/person-summary");
const { ResumeSources } = await import("#/components/resume-sources");
const { PersonProfilePage } = await import("#/routes/p/$personId");
const { Routed } = await import("../scripts/design-system/preview/routed");

/** 名片上的最高学历（`person_card`）：学校、专业、毕业年份取自同一份。 */
function cardEducation(scope: Scope, id: string) {
	return withReadSnapshot(
		scope,
		async (c) =>
			(
				await c.query<{
					school: string;
					major: string;
					graduation_year: number | null;
				}>(
					"select school, major, graduation_year from person_card where person_id=$1",
					[id],
				)
			).rows[0],
	);
}

before(() => seedRecruitingScope(pool));

describe("experience_type、多段教育、来源渠道与外部批量导入", () => {
	const batchInput = {
		source: "ats",
		candidates: [
			{
				candidate_id: "CAND-001",
				pool: "技术定向池",
				name: "陆知远",
				recruitment: "校招",
				education_level: "硕士",
				school: "星海理工学院",
				major: "人工智能",
				graduation_year: 2026,
				school_tier: "QS100",
				overseas_educated: true,
				phone: "13900000001",
				email: "lu@example.test",
				wechat: "lu_ai",
			},
			{
				candidate_id: "CAND-002",
				pool: "公共招聘池",
				name: "许青崖",
				recruitment: "社招",
				education_level: "本科",
				school: "启衡大学",
				major: "软件工程",
				graduation_year: 2021,
				school_tier: "985",
				overseas_educated: false,
				phone: "13900000002",
				email: "xu@example.test",
				wechat: "",
			},
		],
		educations: [
			{
				candidate_id: "CAND-001",
				school: "星海理工学院",
				major: "人工智能",
				education_level: "硕士",
				school_tier: "QS100",
				overseas_educated: true,
				start_date: "2024-09",
				end_date: "2026-06",
				graduation_year: 2026,
			},
			{
				candidate_id: "CAND-001",
				school: "启衡大学",
				major: "计算机科学与技术",
				education_level: "本科",
				school_tier: "985",
				overseas_educated: false,
				start_date: "2020-09",
				end_date: "2024-06",
				graduation_year: 2024,
			},
			{
				candidate_id: "CAND-002",
				school: "启衡大学",
				major: "软件工程",
				education_level: "本科",
				school_tier: "985",
				overseas_educated: false,
				start_date: "2017-09",
				end_date: "2021-06",
				graduation_year: 2021,
			},
		],
		experiences: [
			{
				candidate_id: "CAND-001",
				type: "internship",
				company: "云枢智能",
				title: "大模型推理实习生",
				start_date: "2025-06",
				end_date: "2025-11",
				description: "参与千卡推理调度与 KV Cache 显存优化。",
			},
			{
				candidate_id: "CAND-001",
				type: "project",
				company: "",
				title: "开源稀疏注意力算子库作者",
				start_date: "2024-10",
				end_date: "2025-05",
				description: "从 0 到 1 实现稀疏注意力 CUDA 算子与评测基准。",
			},
			{
				candidate_id: "CAND-002",
				type: "work",
				company: "星澜科技",
				title: "推荐系统高级工程师",
				start_date: "2021-07",
				end_date: "2025-08",
				description: "主导信息流推荐精排与实时特征工程。",
			},
			{
				candidate_id: "CAND-002",
				type: "project",
				company: "",
				title: "开源推荐特征计算框架维护者",
				start_date: "2025-01",
				end_date: "2025-11",
				description: "发起开源实时特征流计算工具。",
			},
		],
	};

	let luId = "";
	let xuId = "";

	before(async () => {
		const baseline = await importRecruitingBatch(
			recruitingBatch(batchInput, "2026-01-15"),
			{ actorId: OWNER },
		);
		luId = baseline.people.get("CAND-001") ?? "";
		xuId = baseline.people.get("CAND-002") ?? "";
		assert.ok(luId && xuId);
	});

	test("批量导入幂等写入，保留经历身份并在更新时清理孤儿经历与说法", async () => {
		const sample = structuredClone(batchInput);
		sample.source = "update-test";
		for (const row of sample.candidates) {
			row.phone = "";
			row.email = "";
		}
		for (const row of sample.experiences) row.title += "（更新用例）";
		const first = await importRecruitingBatch(
			recruitingBatch(sample, "2026-01-15"),
			{ actorId: OWNER },
		);
		assert.equal(first.created, 2);
		const lu = first.people.get("CAND-001");
		const xu = first.people.get("CAND-002");
		assert.ok(lu && xu);
		// 记录初始经历 id 与模拟解析版本
		const beforeRows = (
			await pool.query<{ id: number; experience_type: string; title: string }>(
				"select id, experience_type, title from experience where person_id = $1 order by id",
				[lu],
			)
		).rows;
		assert.equal(beforeRows.length, 2);
		const firstExpId = beforeRows[0]?.id;
		assert.ok(firstExpId);
		await pool.query(
			"update experience set derived_identity = 'v-test' where id = $1",
			[firstExpId],
		);

		// 相同批次重跑：幂等、不重复建人/资料/教育/经历，且保留原经历 id 与 derived_identity
		const second = await importRecruitingBatch(
			recruitingBatch(sample, "2026-01-15"),
			{ actorId: OWNER, batchLabel: "2026校招算法批次" },
		);
		assert.equal(second.created, 0);
		assert.equal(second.updated, 2);
		assert.equal(second.people.get("CAND-001"), lu);

		const afterRows = (
			await pool.query<{ id: number; derived_identity: string | null }>(
				"select id, derived_identity from experience where person_id = $1 order by id",
				[lu],
			)
		).rows;
		assert.deepEqual(
			afterRows.map((r) => r.id),
			beforeRows.map((r) => r.id),
		);
		assert.equal(afterRows[0]?.derived_identity, "v-test");
		const sourceCount = (
			await pool.query<{ n: number }>(
				"select count(*)::int as n from profile_source where person_id = $1",
				[lu],
			)
		).rows[0]?.n;
		assert.equal(sourceCount, 1);

		// 清除模拟解析版本以保持语料版本一致（供后续快照读取）
		await pool.query(
			"update experience set derived_identity = null where id=$1",
			[firstExpId],
		);

		// 更新许青崖的经历：移除项目经历后应清理孤儿经历与孤儿说法
		const xuCandidate = sample.candidates[1];
		const xuEducation = sample.educations[2];
		const xuWork = sample.experiences[2];
		assert.ok(xuCandidate && xuEducation && xuWork);
		const reduced = {
			source: sample.source,
			candidates: [xuCandidate],
			educations: [xuEducation],
			experiences: [xuWork],
		};
		await importRecruitingBatch(recruitingBatch(reduced, "2026-01-15"), {
			actorId: OWNER,
			batchLabel: "2026社招更新",
		});
		const xuExps = (
			await pool.query<{ title: string }>(
				"select title from experience where person_id = $1",
				[xu],
			)
		).rows;
		assert.deepEqual(
			xuExps.map((r) => r.title),
			["推荐系统高级工程师(更新用例)"],
		);
		const orphanPhrase = await pool.query(
			"select 1 from phrase where text = '开源推荐特征计算框架维护者(更新用例)'",
		);
		assert.equal(orphanPhrase.rowCount, 0);

		await pool.query("delete from person where person_id = any($1)", [
			[lu, xu],
		]);
	});

	test("experience_type 约束、内容键区分与 person_card 最近全职优先", async () => {
		await pool.query(
			"insert into person(person_id,name) values('content-key-test','内容键用例')",
		);
		// 内部任职或待业段不允许非 work 类型
		await assert.rejects(
			pool.query(
				`insert into experience(person_id, kind, experience_type, start_date, department, title, months)
				 values ('content-key-test', 'internal', 'internship', '2024-01-01', '算法部', '实习生', 6)`,
			),
			/experience_type_scope_1/,
		);
		await assert.rejects(
			pool.query(
				`insert into experience(person_id, kind, experience_type, unemployed, start_date, months)
				 values ('content-key-test', 'external', 'project', true, '2024-01-01', 3)`,
			),
			/experience_type_scope_1/,
		);

		// 同人同公司同岗位仅 experience_type 不同时，content_key 不同可共存
		const inserted = await pool.query<{ content_key: string }>(
			`insert into experience(person_id, kind, experience_type, start_date, end_date, company, title, description, months)
			 values
			 ('content-key-test', 'external', 'work', '2023-01-01', '2023-06-30', '测试公司', '算法岗', '同描述', 6),
			 ('content-key-test', 'external', 'internship', '2023-01-01', '2023-06-30', '测试公司', '算法岗', '同描述', 6),
			 ('content-key-test', 'external', 'project', '2023-01-01', '2023-06-30', '测试公司', '算法岗', '同描述', 6)
			 returning content_key`,
		);
		assert.equal(new Set(inserted.rows.map((row) => row.content_key)).size, 3);
		// 全职段的内容键不含经历类型，只有实习和项目追加类型
		const work =
			await pool.query(`select content_key, md5(person_id || E'\\x1f' || kind || E'\\x1f' || unemployed::text || E'\\x1f' || (start_date - date '1970-01-01')::text || E'\\x1f' || coalesce((end_date - date '1970-01-01')::text, '') || E'\\x1f' || company || E'\\x1f' || department || E'\\x1f' || department_path || E'\\x1f' || coalesce(company_meta::text, '') || E'\\x1f' || title || E'\\x1f' || seq_l1 || E'\\x1f' || seq_l2 || E'\\x1f' || seq_l3 || E'\\x1f' || level || E'\\x1f' || description) as untyped_key from experience
			where person_id='content-key-test' and experience_type='work'`);
		assert.equal(work.rows[0].content_key, work.rows[0].untyped_key);
		await pool.query("delete from person where person_id = 'content-key-test'");

		// 许青崖既有更近的 project（2025-11）又有全职 work（2025-08），recent_company/title 应优先全职 work
		const xu = await personDetail("all", xuId);
		assert.ok(xu);
		assert.equal(xu.person.recentCompany, "星澜科技");
		assert.equal(xu.person.recentTitle, "推荐系统高级工程师");

		// 陆知远只有 internship（2025-11）与 project（2025-05），无全职时退回最近段
		const lu = await personDetail("all", luId);
		assert.ok(lu);
		assert.equal(lu.person.recentCompany, "云枢智能");
		assert.equal(lu.person.recentTitle, "大模型推理实习生");
	});

	test("experience_type 与 recruitment 筛选、分面及 catalog.experience 查询", async () => {
		const allPeople = {
			conditions: [
				{
					id: "all-people",
					label: "全部可见人员",
					mode: "must" as const,
					from: "person" as const,
					where: "true",
				},
			],
		};
		const outcome = await execute(allPeople, null);
		assert.deepEqual(
			new Set(outcome.facets.experienceType.map((f) => f.value)),
			new Set(["work", "internship", "project"]),
		);
		assert.deepEqual(
			new Set(outcome.facets.recruitment.map((f) => f.value)),
			new Set(["校招", "社招"]),
		);

		const onlyInternship = await execute(allPeople, null, {
			experienceType: ["internship"],
		});
		assert.deepEqual(
			onlyInternship.results.map((r) => r.person.name),
			["陆知远"],
		);

		const onlyCampus = await execute(allPeople, null, {
			recruitment: ["校招"],
		});
		assert.deepEqual(
			onlyCampus.results.map((r) => r.person.name),
			["陆知远"],
		);

		// catalog.experience 按 experience_type = 'project' 查询
		const projectQuery = {
			conditions: [
				{
					id: "proj",
					label: "独立开源项目",
					mode: "must" as const,
					from: "experience" as const,
					where: "e.experience_type = :t",
					params: { t: "project" },
					seek: { patterns: ["开源"] },
				},
			],
		};
		const projectCond = projectQuery.conditions[0];
		assert.ok(projectCond);
		assert.equal((await compileCondition(projectCond)).ok, true);
		const projectResult = await execute(projectQuery, null);
		assert.deepEqual(
			new Set(projectResult.results.map((r) => r.person.name)),
			new Set(["陆知远", "许青崖"]),
		);
	});

	test("person_education RLS 隔离与 catalog.education 多段组合查询", async () => {
		const cat = catalogSchema();
		// 技术中心账号可见技术定向池（陆知远 2 段）+ 公共池（许青崖 1 段）= 3 段
		const techRows = await withReadSnapshot(
			{ account: USER_TECH },
			async (c) => ({
				table: (
					await c.query<{ person_id: string; school: string }>(
						"select person_id, school from person_education",
					)
				).rows,
				view: (
					await c.query<{ person_id: string; school: string }>(
						`select person_id, school from "${cat}".education`,
					)
				).rows,
			}),
		);
		assert.equal(techRows.table.length, 3);
		assert.equal(techRows.view.length, 4);
		assert.ok(
			techRows.view.some(
				(row) => row.person_id === "EMP-1" && row.school === "明德大学",
			),
		);

		// 产品中心账号看不到技术定向池，只能看到公共池（许青崖 1 段），看不到陆知远的任何教育记录
		const otherRows = await withReadSnapshot(
			{ account: USER_OTHER },
			async (c) => ({
				table: (
					await c.query<{ person_id: string }>(
						"select person_id from person_education",
					)
				).rows,
				view: (
					await c.query<{ person_id: string }>(
						`select person_id from "${cat}".education`,
					)
				).rows,
			}),
		);
		assert.deepEqual(
			otherRows.table.map((r) => r.person_id),
			[xuId],
		);
		assert.deepEqual(
			otherRows.view.map((r) => r.person_id),
			[xuId],
		);

		// 组合条件：本科 985 + 硕士人工智能专业 + 25/26 届
		const eduCondition = {
			id: "edu-combo",
			label: "本科 985 且 25/26 届人工智能硕士",
			mode: "must" as const,
			from: "person" as const,
			where:
				"exists (select 1 from education b where b.person_id = p.person_id and b.education = :bachelor and b.school_tier = :tier) and exists (select 1 from education m where m.person_id = p.person_id and m.education = :master and m.major ilike :major and m.graduation_year in (2025, 2026))",
			params: {
				bachelor: "本科",
				tier: "985",
				master: "硕士",
				major: "%人工智能%",
			},
		};
		assert.equal((await compileCondition(eduCondition)).ok, true);
		const explained = await explainCondition(eduCondition, new Map());
		assert.ok(explained.options.length > 0);
		const res = await execute({ conditions: [eduCondition] }, null);
		assert.deepEqual(
			res.results.map((r) => r.person.name),
			["陆知远"],
		);
	});

	test("无 PDF 原件的批量导入档案在详情与 UI 中优雅展示", async () => {
		const profile = await personDetail({ account: USER_TECH }, luId);
		assert.ok(profile);
		assert.equal(profile.person.recruitment, "校招");
		assert.deepEqual(
			profile.educations.map((ed) => [ed.major, ed.graduationYear]),
			[
				["人工智能", 2026],
				["计算机科学与技术", 2024],
			],
		);
		assert.equal(profile.sources.length, 1);
		assert.equal(profile.sources[0]?.has_file, false);
		assert.equal(profile.sources[0]?.source_kind, "recruiting_batch");

		// 预览端点对无原件的批量导入资料返回 404 而非报错
		const firstSource = profile.sources[0];
		assert.ok(firstSource);
		const resp = await resumeResponse(USER_TECH, firstSource.id, false);
		assert.equal(resp.status, 404);

		// SSR 渲染：不出现失效的预览按钮/原件对照/iframe；概要写联系方式，
		// 专业、届别、教育经历和实习/项目徽章在履历里
		const today = "2026-12-03";
		const summaryHtml = renderToStaticMarkup(
			<Routed url={`/p/${luId}`}>
				<PersonSummary
					owner={profile.owner}
					person={profile.person}
					sources={profile.sources}
					today={today}
				/>
			</Routed>,
		);
		assert.doesNotMatch(summaryHtml, /预览简历/);
		assert.match(summaryHtml, /13900000001/);

		const data = { ...profile, lists: { members: [], matches: [] } };
		const profileHtml = renderToStaticMarkup(
			<Routed url={`/p/${luId}`}>
				<PersonProfilePage data={data} today={today} />
			</Routed>,
		);
		assert.doesNotMatch(profileHtml, /履历与原件对照/);
		assert.doesNotMatch(profileHtml, /预览简历/);
		assert.match(profileHtml, /简历原件/);
		assert.doesNotMatch(profileHtml, /简历原件 · /);
		assert.match(profileHtml, /教育经历/);
		assert.match(profileHtml, /人工智能/);
		assert.match(profileHtml, /2024-09 至 2026-06/);
		assert.match(profileHtml, /星海理工学院/);
		assert.match(profileHtml, /启衡大学/);
		assert.match(profileHtml, /实习/);
		assert.match(profileHtml, /项目经历/);

		const openEdHtml = renderToStaticMarkup(
			<Routed url={`/p/${luId}`}>
				<PersonProfilePage
					data={{
						...data,
						educations: [
							{
								school: "未明学院",
								major: "计算机",
								educationLevel: "硕士",
								schoolTier: "",
								overseasEducated: null,
								startDate: "2024-09-01",
								endDate: null,
								graduationYear: null,
							},
						],
						timeline: [],
						touches: [],
					}}
					today={today}
				/>
			</Routed>,
		);
		assert.match(openEdHtml, /2024-09 入学/);
		assert.doesNotMatch(openEdHtml, /至今/);

		const sourcesHtml = renderToStaticMarkup(
			<Routed url={`/p/${luId}`}>
				<ResumeSources items={profile.sources} />
			</Routed>,
		);
		assert.doesNotMatch(sourcesHtml, /<iframe/);
		assert.doesNotMatch(sourcesHtml, /\/api\/resumes\//);
		assert.match(sourcesHtml, /批量导入/);
	});
	test("只读、停用、封禁和跨组织导入整批拒绝且零写入", async () => {
		for (const [id, access, banned] of [
			["disabled", "none", false],
			["banned", "operate", true],
			["outside", "operate", false],
		] as const)
			await pool.query(
				"insert into auth_user(id,name,email,username,external_pool_access,banned) values($1,$1,$1 || '@test.invalid',$1,$2,$3)",
				[id, access, banned],
			);
		const tables = [
			"person",
			"profile_source",
			"person_identity",
			"pool_member",
			"person_education",
			"experience",
			"profile_experience",
			"interview_process",
			"interview_round",
			"audit_event",
		];
		const snapshot = async () =>
			Promise.all(
				tables.map(
					async (table) =>
						(
							await pool.query(
								`select to_jsonb(t) as row from ${table} t order by to_jsonb(t)`,
							)
						).rows,
				),
			);
		const before = await snapshot();
		const batch = recruitingBatch(
			{ ...batchInput, candidates: [...batchInput.candidates].reverse() },
			"2026-01-15",
		);
		for (const actorId of [USER_TECH, "disabled", "banned", "outside"]) {
			await assert.rejects(
				importRecruitingBatch(batch, { actorId }),
				/维护权限|找不到这个人才池/,
			);
			assert.deepEqual(await snapshot(), before);
		}
	});

	test("匹配全部可见身份，编号按来源隔离，不跨权限合人", async () => {
		const first = batchInput.candidates[0];
		const second = batchInput.candidates[1];
		assert.ok(first && second);
		const save = (source: string, candidate: typeof first, actorId = OWNER) =>
			importRecruitingBatch(
				recruitingBatch({ source, candidates: [candidate] }, "2026-01-15"),
				{ actorId },
			);
		await assert.rejects(
			save("ats", { ...first, phone: second.phone }),
			(error: Error) =>
				/candidates 第 1 行.*身份冲突/.test(error.message) &&
				!error.message.includes(first.candidate_id),
		);
		await assert.rejects(
			save("ats", { ...first, candidate_id: "split", email: second.email }),
			(error: Error) =>
				/candidates 第 1 行.*身份冲突/.test(error.message) &&
				!error.message.includes("split"),
		);
		const unrelated = await save("另一个来源", {
			...first,
			phone: "",
			email: "",
		});
		assert.equal(unrelated.created, 1);
		const id = unrelated.people.get(first.candidate_id);
		assert.notEqual(id, luId);
		await pool.query(
			"insert into auth_user(id,name,email,username,external_pool_access) values ('public-writer','测试','writer@test.invalid','public_writer','operate')",
		);
		const hidden = await save(
			"ats",
			{ ...first, pool: PUBLIC_POOL },
			"public-writer",
		);
		assert.equal(hidden.created, 1);
		assert.notEqual(hidden.people.get(first.candidate_id), luId);
		assert.deepEqual(
			(
				await pool.query(
					"select value from person_identity where person_id=$1 and kind='candidate_id'",
					[id],
				)
			).rows,
			[{ value: "另一个来源:CAND-001" }],
		);
		await pool.query("delete from person where person_id=any($1)", [
			[id, hidden.people.get(first.candidate_id)],
		]);
	});

	test("晚到批次保留新批次和当前 PDF 的名片、联系方式、教育与经历", async () => {
		const base = batchInput.candidates[0],
			exp = batchInput.experiences[0],
			ed = batchInput.educations[0];
		assert.ok(base && exp && ed);
		const candidate = {
			...base,
			candidate_id: "versions",
			phone: "",
			email: "versions@test.invalid",
		};
		const save = (day: string, name: string, email: string) =>
			importRecruitingBatch(
				recruitingBatch(
					{
						source: "ats",
						candidates: [{ ...candidate, name, email }],
						educations: [
							{ ...ed, school: name, candidate_id: candidate.candidate_id },
						],
						experiences: [
							{ ...exp, title: name, candidate_id: candidate.candidate_id },
						],
					},
					day,
				),
				{ actorId: OWNER },
			);
		const result = await save("2026-02-01", "新版", "current@test.invalid");
		const id = result.people.get("versions");
		await save("2026-01-01", "晚到", "old@test.invalid");
		const profile = async () =>
			(
				await pool.query(
					"select parsed, captured_at::date::text as day from profile_source where person_id=$1 and source_kind='recruiting_batch'",
					[id],
				)
			).rows[0];
		assert.equal((await profile()).day, "2026-02-01");
		assert.equal((await profile()).parsed.name, "新版");
		await pool.query(
			"insert into resume_file(id,sha256,size_bytes) values ('test-pdf','versions',1)",
		);
		await pool.query(
			`insert into profile_source(id,person_id,pool_id,source_kind,resume_file_id,filename,captured_at,parsed)
			select 'latest-pdf',person_id,pool_id,'pdf_resume','test-pdf','fixture.pdf','2026-03-01',parsed || '{"name":"PDF 名片","school":"PDF 学校"}'::jsonb from profile_source where person_id=$1`,
			[id],
		);
		await pool.query(
			"update profile_experience set profile_id='latest-pdf' where person_id=$1",
			[id],
		);
		await pool.query(
			"update person_education set school='PDF 学校' where person_id=$1",
			[id],
		);
		const current = async () =>
			(
				await pool.query(
					`select m.contacts, (select jsonb_agg(i.value order by i.value) from person_identity i where i.person_id=m.person_id and kind in ('phone','email')) as hashes,
			(select jsonb_agg(to_jsonb(e)) from person_education e where e.person_id=m.person_id) as schools,
			(select jsonb_agg(to_jsonb(pe)) from profile_experience pe where pe.person_id=m.person_id) as segments
			from pool_member m where person_id=$1`,
					[id],
				)
			).rows[0];
		const before = await current();
		await save("2026-02-15", "历史补录", "history@test.invalid");
		assert.equal((await profile()).parsed.name, "历史补录");
		assert.deepEqual(await current(), before);
		assert.ok(id);
		assert.equal((await personDetail("all", id))?.person.name, "PDF 名片");
		await pool.query("delete from person_education where person_id=$1", [id]);
		const cat = catalogSchema();
		assert.deepEqual(
			await withReadSnapshot(
				{ account: USER_TECH },
				async (c) =>
					(
						await c.query(
							`select school from "${cat}".education where person_id=$1`,
							[id],
						)
					).rows,
			),
			[{ school: "PDF 学校" }],
		);
		const inherited = await importRecruitingBatch(
			recruitingBatch({ source: "ats", candidates: [candidate] }, "2026-03-15"),
			{ actorId: OWNER },
		);
		assert.equal(inherited.updated, 1);
		const currentProfile = await personDetail({ account: USER_TECH }, id);
		assert.ok(currentProfile);
		assert.equal(
			(await cardEducation({ account: USER_TECH }, id))?.school,
			"PDF 学校",
		);
		assert.equal(currentProfile.timeline[0]?.title, "新版");
		assert.ok(currentProfile.sources.some((s) => s.latest && !s.has_file));
		assert.ok(
			currentProfile.sources.some(
				(s) => !s.latest && s.id === "latest-pdf" && s.has_file,
			),
		);
		const refs = await pool.query(
			"select s.source_kind from profile_experience pe join profile_source s on s.id=pe.profile_id where pe.person_id=$1",
			[id],
		);
		assert.deepEqual(refs.rows, [{ source_kind: "recruiting_batch" }]);
		await pool.query("delete from person where person_id=$1", [id]);
	});

	test("分阶段教育查学校与学校档，跨池补全属性且不混拼最高学历", async () => {
		const base = batchInput.candidates[0],
			undergrad = batchInput.educations[1],
			master = batchInput.educations[0];
		assert.ok(base && undergrad && master);
		const candidate = {
			...base,
			candidate_id: "stages",
			school: "其他学校",
			education_level: "本科",
			phone: "",
			email: "",
		};
		const stages = [
			{
				...master,
				candidate_id: "stages",
				major: "",
				school_tier: "",
				overseas_educated: null,
			},
			{
				...undergrad,
				candidate_id: "stages",
				school: "仅本科出现的大学",
				school_tier: "本科特有档",
			},
		];
		const created = await importRecruitingBatch(
			recruitingBatch({
				source: "ats",
				candidates: [candidate],
				educations: stages,
			}),
			{ actorId: OWNER },
		);
		const id = created.people.get("stages");
		assert.ok(id);
		const card = await cardEducation("all", id);
		assert.equal(card?.school, master.school);
		assert.equal(card?.major, "");
		const { discover } = await import("#/server/discover");
		const names = await discover(
			{ account: USER_TECH },
			{ relation: "education", column: "school", match: ["仅本科"] },
		);
		assert.ok(names.kind === "names");
		assert.deepEqual(names.found[0]?.values, [
			{ name: "仅本科出现的大学", people: 1 },
		]);
		const tiers = await discover(
			{ account: USER_TECH },
			{ relation: "education", column: "school_tier" },
		);
		assert.ok(
			tiers.kind === "values" &&
				tiers.values.some((v) => v.name === "本科特有档"),
		);
		await pool.query(
			`insert into person_education(person_id,origin,school,major,education_level,education_rank,graduation_year,start_date,end_date,school_tier,overseas_educated)
			select person_id,$2,school,major,education_level,education_rank,graduation_year,start_date,end_date,'985',true from person_education where person_id=$1 and education_level='硕士'`,
			[id, PUBLIC_POOL],
		);
		const cat = catalogSchema();
		const merged = await withReadSnapshot(
			{ account: USER_TECH },
			async (c) =>
				(
					await c.query(
						`select school_tier,overseas from "${cat}".education where person_id=$1 and education='硕士'`,
						[id],
					)
				).rows,
		);
		assert.deepEqual(merged, [{ school_tier: "985", overseas: "是" }]);
		const details = (
			await personDetail({ account: USER_TECH }, id)
		)?.educations.filter((e) => e.educationLevel === "硕士");
		assert.equal(details?.length, 1);
		assert.equal(details?.[0]?.schoolTier, "985");
		assert.equal(details?.[0]?.overseasEducated, true);
		await pool.query("delete from person where person_id=$1", [id]);
	});

	test("详情的教育经历和目录同一份：人事只有学历摘要、人才池有逐段时两段都在", async () => {
		// EMP-1 的人事档案只有最高学历「明德大学 硕士」，入池的简历另有一段「启衡大学 本科」
		await pool.query(
			"insert into pool_member(pool_id,person_id,added_by,contacts) values($1,'EMP-1',$2,'{}')",
			[TECH_POOL, OWNER],
		);
		await pool.query(
			`insert into profile_source(person_id,source_kind,pool_id,created_by,parsed)
			 values('EMP-1','recruiting_batch',$1,$2,$3)`,
			[
				TECH_POOL,
				OWNER,
				JSON.stringify({
					name: "已入职算法员工",
					education: "本科",
					school: "启衡大学",
					major: "软件工程",
					graduationYear: "2018",
					contacts: { phone: "", email: "", wechat: "" },
					experiences: [],
				}),
			],
		);
		await pool.query(
			`insert into person_education(person_id,origin,school,major,education_level,education_rank,graduation_year,start_date,end_date,school_tier)
			 values('EMP-1',$1,'启衡大学','软件工程','本科',3,2018,'2014-09-01','2018-06-30','211')`,
			[TECH_POOL],
		);
		const cat = catalogSchema();
		const segments = async (scope: Scope) => {
			const detail = await personDetail(scope, "EMP-1");
			assert.ok(detail);
			const catalog = await withReadSnapshot(
				scope,
				async (c) =>
					(
						await c.query<{
							school: string | null;
							major: string | null;
							education: string | null;
							school_tier: string | null;
							overseas: string | null;
							start_date: string | null;
							end_date: string | null;
							graduation_year: number | null;
						}>(
							`select school,major,education,school_tier,overseas,start_date::text,end_date::text,graduation_year
							 from "${cat}".education where person_id='EMP-1'`,
						)
					).rows,
			);
			const sorted = (rows: object[]) =>
				rows.map((r) => JSON.stringify(r)).sort();
			assert.deepEqual(
				sorted(detail.educations),
				sorted(
					catalog.map((r) => ({
						school: r.school ?? "",
						major: r.major ?? "",
						educationLevel: r.education ?? "",
						schoolTier: r.school_tier ?? "",
						overseasEducated: r.overseas === null ? null : r.overseas === "是",
						startDate: r.start_date,
						endDate: r.end_date,
						graduationYear: r.graduation_year,
					})),
				),
			);
			return detail.educations.map((e) => [
				e.school,
				e.educationLevel,
				e.startDate,
			]);
		};
		assert.deepEqual(await segments({ account: USER_TECH }), [
			["明德大学", "硕士", null],
			["启衡大学", "本科", "2014-09-01"],
		]);
		// 看不到人才池的账号只有人事的那一段
		assert.deepEqual(await segments({ account: USER_COE }), [
			["明德大学", "硕士", null],
		]);
		await pool.query("delete from person_education where person_id='EMP-1'");
		await pool.query(
			"delete from profile_source where person_id='EMP-1' and pool_id is not null",
		);
		await pool.query("delete from pool_member where person_id='EMP-1'");
	});
});
