import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { recruitingBatch } from "#/corpus/recruiting-contract";
import { OWNER, setup } from "./fixture";

const stop = await setup({ corpusWriter: true });
after(stop);

const { pool } = await import("#/db");
const { catalogSchema } = await import("#/db/catalog-schema");
const { withReadSnapshot } = await import("#/db/snapshot");
const { importRecruitingBatch } = await import("#/corpus/recruiting-import");
const { execute, compileCondition } = await import("#/search/execute");
const { personData, personDetail } = await import("#/server/data");
const { explainCondition } = await import("#/server/explain");
const { resumeResponse } = await import("#/server/resume-files");
const { PersonSummary } = await import("#/components/person-summary");
const { ResumeSources } = await import("#/components/resume-sources");
const { PersonProfile } = await import("#/routes/p/$personId");
const { Routed } = await import("../scripts/design-system/preview/routed");

const PUBLIC_POOL = "pool-public-test";
const ORG_POOL = "pool-org-tech-test";
const USER_TECH = "user-tech-reader";
const USER_OTHER = "user-other-reader";

before(async () => {
	await pool.query(
		`insert into auth_user(id, name, email, username, role, external_pool_access) values
		 ($1, '技术读者', 'tech@test.invalid', 'tech_reader', 'user', 'read'),
		 ($2, '其他部门读者', 'other@test.invalid', 'other_reader', 'user', 'read')`,
		[USER_TECH, USER_OTHER],
	);
	await pool.query(
		`insert into account_scope(user_id, org_path) values
		 ($1, '示例科技>技术中心'),
		 ($2, '示例科技>产品中心')`,
		[USER_TECH, USER_OTHER],
	);
	await pool.query(
		`insert into talent_pool(id, name, visibility, org_path, created_by) values
		 ($1, '公共招聘池', 'public', null, $3),
		 ($2, '技术定向池', 'org', '示例科技>技术中心', $3)`,
		[PUBLIC_POOL, ORG_POOL, OWNER],
	);
	await pool.query(
		`insert into person(person_id, name, school, major, graduation_year, education_level, education_rank, school_tier, overseas_educated)
		 values ('EMP-1', '在职示例', '明德大学', '计算机科学', 2020, '硕士', 4, '985', false)`,
	);
	await pool.query(
		`insert into employment(person_id, emp_id, cur_dept, cur_dept_path, cur_title, cur_level, cur_level_band, cur_level_rank, recruitment)
		 values ('EMP-1', 'E9001', '算法部', '示例科技>技术中心>算法部', '高级算法工程师', 'P7', 'P7', 7, '社招')`,
	);
	await pool.query(
		`insert into profile_source(person_id, source_kind) values ('EMP-1', 'hris')`,
	);
});

describe("experience_type、多段教育、来源渠道与外部批量导入", () => {
	const batchInput = {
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

	test("批量导入幂等写入，保留经历身份并在更新时清理孤儿经历与说法", async () => {
		const first = await importRecruitingBatch(
			recruitingBatch(batchInput, "2026-01-15"),
			{ actorId: OWNER, batchLabel: "2026校招算法批次" },
		);
		assert.equal(first.created, 2);
		assert.equal(first.updated, 0);
		luId = first.people.get("CAND-001") ?? "";
		xuId = first.people.get("CAND-002") ?? "";
		assert.ok(luId && xuId);

		// 记录初始经历 id 与模拟解析版本
		const beforeRows = (
			await pool.query<{ id: number; experience_type: string; title: string }>(
				"select id, experience_type, title from experience where person_id = $1 order by id",
				[luId],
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
			recruitingBatch(batchInput, "2026-01-15"),
			{ actorId: OWNER, batchLabel: "2026校招算法批次" },
		);
		assert.equal(second.created, 0);
		assert.equal(second.updated, 2);
		assert.equal(second.people.get("CAND-001"), luId);

		const afterRows = (
			await pool.query<{ id: number; derived_identity: string | null }>(
				"select id, derived_identity from experience where person_id = $1 order by id",
				[luId],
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
				[luId],
			)
		).rows[0]?.n;
		assert.equal(sourceCount, 1);

		// 清除模拟解析版本以保持语料版本一致（供后续快照读取）
		await pool.query("update experience set derived_identity = null");

		// 更新许青崖的经历：移除项目经历后应清理孤儿经历与孤儿说法
		const xuCandidate = batchInput.candidates[1];
		const xuEducation = batchInput.educations[2];
		const xuWork = batchInput.experiences[2];
		assert.ok(xuCandidate && xuEducation && xuWork);
		const reduced = {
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
				[xuId],
			)
		).rows;
		assert.deepEqual(
			xuExps.map((r) => r.title),
			["推荐系统高级工程师"],
		);
		const orphanPhrase = await pool.query(
			"select 1 from phrase where text = '开源推荐特征计算框架维护者'",
		);
		assert.equal(orphanPhrase.rowCount, 0);

		// 恢复完整批次供后续检索测试使用
		await importRecruitingBatch(recruitingBatch(batchInput, "2026-01-15"), {
			actorId: OWNER,
			batchLabel: "2026校招算法批次",
		});
	});

	test("experience_type 约束、内容键区分与 person_card 最近全职优先", async () => {
		// 内部任职或待业段不允许非 work 类型
		await assert.rejects(
			pool.query(
				`insert into experience(person_id, kind, experience_type, start_date, department, title, months)
				 values ('EMP-1', 'internal', 'internship', '2024-01-01', '算法部', '实习生', 6)`,
			),
			/experience_type_scope_1/,
		);
		await assert.rejects(
			pool.query(
				`insert into experience(person_id, kind, experience_type, unemployed, start_date, months)
				 values ('EMP-1', 'external', 'project', true, '2024-01-01', 3)`,
			),
			/experience_type_scope_1/,
		);

		// 同人同公司同岗位仅 experience_type 不同时，content_key 不同可共存
		const inserted = await pool.query<{ content_key: string }>(
			`insert into experience(person_id, kind, experience_type, start_date, end_date, company, title, description, months)
			 values
			 ('EMP-1', 'external', 'work', '2023-01-01', '2023-06-30', '测试公司', '算法岗', '同描述', 6),
			 ('EMP-1', 'external', 'internship', '2023-01-01', '2023-06-30', '测试公司', '算法岗', '同描述', 6)
			 returning content_key`,
		);
		assert.equal(inserted.rows.length, 2);
		assert.notEqual(
			inserted.rows[0]?.content_key,
			inserted.rows[1]?.content_key,
		);
		await pool.query("delete from experience where person_id = 'EMP-1'");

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
		const outcome = await execute(
			{
				conditions: [
					{
						id: "all-people",
						label: "全部可见人员",
						mode: "must",
						from: "person",
						where: "true",
					},
				],
			},
			null,
		);
		assert.deepEqual(
			new Set(outcome.facets.experienceType.map((f) => f.value)),
			new Set(["work", "internship", "project"]),
		);
		assert.deepEqual(
			new Set(outcome.facets.recruitment.map((f) => f.value)),
			new Set(["校招", "社招"]),
		);

		const onlyInternship = await execute(
			{
				conditions: [
					{
						id: "all-people",
						label: "全部可见人员",
						mode: "must",
						from: "person",
						where: "true",
					},
				],
			},
			null,
			{ experienceType: ["internship"] },
		);
		assert.deepEqual(
			onlyInternship.results.map((r) => r.person.name),
			["陆知远"],
		);

		const onlyCampus = await execute(
			{
				conditions: [
					{
						id: "all-people",
						label: "全部可见人员",
						mode: "must",
						from: "person",
						where: "true",
					},
				],
			},
			null,
			{ recruitment: ["校招"] },
		);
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
		assert.equal(techRows.view.length, 3);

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
		const profile = await personData({ account: USER_TECH }, luId);
		assert.ok(profile);
		assert.equal(profile.person.major, "人工智能");
		assert.equal(profile.person.graduationYear, 2026);
		assert.equal(profile.person.recruitment, "校招");
		assert.equal(profile.educations.length, 2);
		assert.equal(profile.sources.length, 1);
		assert.equal(profile.sources[0]?.has_file, false);
		assert.equal(profile.sources[0]?.source_kind, "recruiting_batch");

		// 预览端点对无原件的批量导入资料返回 404 而非报错
		const firstSource = profile.sources[0];
		assert.ok(firstSource);
		const resp = await resumeResponse(USER_TECH, firstSource.id, false);
		assert.equal(resp.status, 404);

		// SSR 渲染：不出现失效的预览按钮/原件对照/iframe，展示专业、届别、渠道、教育经历、实习/项目徽章
		const summaryHtml = renderToStaticMarkup(
			<Routed url={`/p/${luId}`}>
				<PersonSummary person={profile.person} sources={profile.sources} />
			</Routed>,
		);
		assert.doesNotMatch(summaryHtml, /预览简历/);
		assert.match(summaryHtml, /校招/);
		assert.match(summaryHtml, /人工智能/);
		assert.match(summaryHtml, /2026届/);
		assert.match(summaryHtml, /13900000001/);

		const profileHtml = renderToStaticMarkup(
			<Routed url={`/p/${luId}`}>
				<PersonProfile
					educations={profile.educations}
					lists={{ members: [], matches: [] }}
					person={profile.person}
					segments={profile.segments}
					sources={profile.sources}
					touches={profile.touches}
				/>
			</Routed>,
		);
		assert.doesNotMatch(profileHtml, /履历与原件对照/);
		assert.doesNotMatch(profileHtml, /预览简历/);
		assert.match(profileHtml, /教育经历/);
		assert.match(profileHtml, /星海理工学院/);
		assert.match(profileHtml, /启衡大学/);
		assert.match(profileHtml, /实习/);
		assert.match(profileHtml, /项目经历/);

		const sourcesHtml = renderToStaticMarkup(
			<Routed url={`/p/${luId}`}>
				<ResumeSources
					embedPreview
					items={profile.sources}
					personId={profile.person.personId}
				/>
			</Routed>,
		);
		assert.doesNotMatch(sourcesHtml, /<iframe/);
		assert.doesNotMatch(sourcesHtml, /\/api\/resumes\//);
		assert.match(sourcesHtml, /批量导入/);
	});
});
