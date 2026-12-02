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
const { PersonInterviews } = await import("#/components/person-interviews");
const { PersonSections } = await import("#/components/person-sections");
const { PersonProfile } = await import("#/routes/p/$personId");
const { Routed } = await import("../scripts/design-system/preview/routed");

const PUBLIC_POOL = "pool-iv-public";
const TECH_POOL = "pool-iv-tech";
const USER_TECH = "user-iv-tech";
const USER_OTHER = "user-iv-other";
const USER_COE = "user-iv-coe";

before(async () => {
	await pool.query(
		`insert into auth_user(id, name, email, username, role, external_pool_access) values
		 ($1, '技术读者', 'iv-tech@test.invalid', 'iv_tech', 'user', 'read'),
		 ($2, '产品读者', 'iv-other@test.invalid', 'iv_other', 'user', 'read'),
		 ($3, '纯内部COE', 'iv-coe@test.invalid', 'iv_coe', 'user', 'none')`,
		[USER_TECH, USER_OTHER, USER_COE],
	);
	await pool.query(
		`insert into account_scope(user_id, org_path) values
		 ($1, '示例科技>技术中心'),
		 ($2, '示例科技>产品中心'),
		 ($3, '示例科技')`,
		[USER_TECH, USER_OTHER, USER_COE],
	);
	await pool.query(
		`insert into talent_pool(id, name, visibility, org_path, created_by) values
		 ($1, '面评公共池', 'public', null, $3),
		 ($2, '面评技术池', 'org', '示例科技>技术中心', $3)`,
		[PUBLIC_POOL, TECH_POOL, OWNER],
	);
	await pool.query(
		`insert into person(person_id, name, school, major, graduation_year, education_level, education_rank, school_tier, overseas_educated)
		 values ('EMP-IV-1', '已入职算法员工', '明德大学', '计算机科学', 2021, '硕士', 4, '985', false)`,
	);
	await pool.query(
		`insert into employment(person_id, emp_id, cur_dept, cur_dept_path, cur_title, cur_level, cur_level_band, cur_level_rank, recruitment)
		 values ('EMP-IV-1', 'E9901', '算法部', '示例科技>技术中心>算法部', '高级算法工程师', 'P7', 'P7', 7, '社招')`,
	);
	await pool.query(
		`insert into profile_source(person_id, source_kind) values ('EMP-IV-1', 'hris')`,
	);
	// 为已入职员工写入入职前历史面试记录，验证具读池权限账号可见而纯内部 COE 不可见
	const insertedProc = await pool.query<{ id: number }>(
		`insert into interview_process(
			person_id, external_id, recruitment, job_title, job_seq_l1, job_seq_l2,
			target_level, applied_at, ended_at, outcome, outcome_reason, overall_score, evaluation_missing
		)
		values (
			'EMP-IV-1', 'EMP-PROC-2023', '社招', '高级算法工程师', '技术', '算法',
			'P7', '2023-05-01', '2023-05-28', '面试通过', '已入职', '4.5/5', false
		)
		returning id`,
	);
	const empProcId = insertedProc.rows[0]?.id;
	assert.ok(empProcId);
	await pool.query(
		`insert into interview_round(
			process_id, person_id, round_no, round_name, interviewed_at, result, round_score,
			dimension_scores, comment, strengths, weaknesses, risks
		)
		values (
			$1, 'EMP-IV-1', 1, '一面', '2023-05-12', '通过', '4.5/5',
			'{"推荐算法": 4.6}'::jsonb, '入职前技术面评价扎实。', '召回排序基础好', '', ''
		)`,
		[empProcId],
	);
});

describe("历史面试评价全链路", () => {
	const techCandidate = {
		candidate_id: "IV-CAND-01",
		pool: "面评技术池",
		name: "季明川",
		recruitment: "社招",
		education_level: "硕士",
		school: "启衡大学",
		major: "计算机科学与技术",
		graduation_year: 2021,
		school_tier: "985",
		overseas_educated: false,
		phone: "13700001001",
		email: "ji@example.test",
		wechat: "",
	};
	const publicCandidate = {
		candidate_id: "IV-CAND-02",
		pool: "面评公共池",
		name: "程若安",
		recruitment: "校招",
		education_level: "硕士",
		school: "明德大学",
		major: "人工智能",
		graduation_year: 2026,
		school_tier: "985",
		overseas_educated: false,
		phone: "13700001002",
		email: "cheng@example.test",
		wechat: "",
	};

	let jiId = "";
	let chengId = "";

	test("幂等重跑并保留同一候选人多次投递的历史流程", async () => {
		const batch1 = recruitingBatch(
			{
				candidates: [techCandidate, publicCandidate],
				experiences: [
					{
						candidate_id: "IV-CAND-01",
						type: "work",
						company: "星澜科技",
						title: "高级推荐算法工程师",
						start_date: "2021-07",
						end_date: "2025-10",
						description: "主导推荐精排与大模型推理加速。",
					},
					{
						candidate_id: "IV-CAND-02",
						type: "internship",
						company: "云枢智能",
						title: "推荐算法实习生",
						start_date: "2025-05",
						end_date: "2025-10",
						description: "参与推荐系统离线评测与特征建模。",
					},
				],
				interviews: [
					{
						process_id: "PROC-2024-01",
						candidate_id: "IV-CAND-01",
						recruitment: "社招",
						job_title: "推荐算法专家",
						job_seq_l1: "技术",
						job_seq_l2: "算法",
						target_level: "P7",
						applied_at: "2024-04-10",
						ended_at: "2024-05-02",
						outcome: "未通过",
						outcome_reason: "定级不符",
						overall_score: "3.4/5",
						evaluation_missing: false,
					},
					{
						process_id: "PROC-2025-EMPTY",
						candidate_id: "IV-CAND-02",
						recruitment: "校招",
						job_title: "推荐算法工程师",
						job_seq_l1: "技术",
						job_seq_l2: "算法",
						target_level: "P6",
						applied_at: "2025-03-01",
						ended_at: "2025-03-10",
						outcome: "未面试",
						outcome_reason: "候选人暂缓",
						overall_score: "",
						evaluation_missing: true,
					},
				],
				interview_rounds: [
					{
						process_id: "PROC-2024-01",
						round_no: 1,
						round_name: "一面",
						interviewed_at: "2024-04-16",
						result: "通过",
						round_score: "4.1/5",
						dimension_scores: { 推荐精排: 4.3, 工程实现: 3.9 },
						comment: "推荐业务理解较深，但大规模架构经验尚浅。",
						strengths: "精排特征建模扎实",
						weaknesses: "跨团队架构经验不足",
						risks: "",
					},
					{
						process_id: "PROC-2024-01",
						round_no: 2,
						round_name: "二面",
						interviewed_at: "2024-04-25",
						result: "未通过",
						round_score: "3.2/5",
						dimension_scores: { 定级匹配: 3.0 },
						comment: "当时未达到 P7 专家定级要求。",
						strengths: "",
						weaknesses: "缺少大团队主导案例",
						risks: "",
					},
				],
			},
			"2026-01-15",
		);
		const first = await importRecruitingBatch(batch1, { actorId: OWNER });
		assert.equal(first.interviews, 2);
		assert.equal(first.interviewRounds, 2);
		jiId = first.people.get("IV-CAND-01") ?? "";
		chengId = first.people.get("IV-CAND-02") ?? "";
		assert.ok(jiId && chengId);

		// 第二批只导入季明川 2025 年的新投递流程：不应覆盖或删除 2024 年旧流程
		const batch2 = recruitingBatch(
			{
				candidates: [techCandidate],
				experiences: [
					{
						candidate_id: "IV-CAND-01",
						type: "work",
						company: "星澜科技",
						title: "高级推荐算法工程师",
						start_date: "2021-07",
						end_date: "2025-10",
						description: "主导推荐精排与大模型推理加速。",
					},
				],
				interviews: [
					{
						process_id: "PROC-2025-02",
						candidate_id: "IV-CAND-01",
						recruitment: "社招",
						job_title: "资深推荐与推理算法工程师",
						job_seq_l1: "技术",
						job_seq_l2: "算法",
						target_level: "P7",
						applied_at: "2025-09-12",
						ended_at: "2025-10-20",
						outcome: "通过未入职",
						outcome_reason: "Offer拒接",
						overall_score: "4.5/5",
						evaluation_missing: false,
					},
				],
				interview_rounds: [
					{
						process_id: "PROC-2025-02",
						round_no: 1,
						round_name: "一面",
						interviewed_at: "2025-09-18",
						result: "通过",
						round_score: "4.6/5",
						dimension_scores: { 推荐架构: 4.6, 推理优化: 4.7 },
						comment: "成长迅速，兼具推荐精排与推理算子优化能力。",
						strengths: "双栈能力稀缺，工程落地强",
						weaknesses: "",
						risks: "薪酬预期较高，需提前对齐总包空间",
					},
				],
			},
			"2026-01-15",
		);
		const second = await importRecruitingBatch(batch2, { actorId: OWNER });
		assert.equal(second.interviews, 1);
		assert.equal(second.interviewRounds, 1);

		// 幂等重跑第二批：流程数与轮次数保持不变
		await importRecruitingBatch(batch2, { actorId: OWNER });
		const detail = await personDetail("all", jiId);
		assert.ok(detail);
		assert.equal(detail.interviews.length, 2);
		assert.deepEqual(
			detail.interviews.map((iv) => iv.outcome),
			["通过未入职", "未通过"],
		);
		assert.equal(detail.interviews[0]?.rounds.length, 1);
		assert.equal(detail.interviews[1]?.rounds.length, 2);
	});

	test("严格 RLS 隔离：可见池可见、无池权限/COE 不可见、已入职员工对有池权限账号只读可见", async () => {
		const cat = catalogSchema();
		const queryScope = (account: string) =>
			withReadSnapshot({ account }, async (c) => ({
				processes: (
					await c.query<{ person_id: string; external_id: string }>(
						"select person_id, external_id from interview_process order by person_id, external_id",
					)
				).rows,
				rounds: (
					await c.query<{ person_id: string }>(
						"select person_id from interview_round",
					)
				).rows,
				viewProcess: (
					await c.query<{ person_id: string }>(
						`select person_id from "${cat}".interview`,
					)
				).rows,
				viewRound: (
					await c.query<{ person_id: string }>(
						`select person_id from "${cat}".interview_round`,
					)
				).rows,
			}));

		// 技术读者（可看公共池 + 技术池 + 技术中心已入职员工）：可见 3 人的全部 4 条流程、4 条轮次
		const tech = await queryScope(USER_TECH);
		assert.equal(tech.processes.length, 4);
		assert.equal(tech.rounds.length, 4);
		assert.equal(tech.viewProcess.length, 4);
		assert.equal(tech.viewRound.length, 4);
		assert.ok(tech.processes.some((r) => r.person_id === "EMP-IV-1"));

		const empProfileForTech = await personData(
			{ account: USER_TECH },
			"EMP-IV-1",
		);
		assert.equal(empProfileForTech?.interviews.length, 1);
		assert.equal(empProfileForTech?.interviews[0]?.outcome, "面试通过");

		// 产品读者（仅公共池 + 产品中心）：仅可见程若安，不可见技术池季明川，也不可见技术中心员工
		const other = await queryScope(USER_OTHER);
		assert.deepEqual(
			other.processes.map((r) => r.person_id),
			[chengId],
		);
		assert.equal(other.rounds.length, 0);
		assert.deepEqual(
			other.viewProcess.map((r) => r.person_id),
			[chengId],
		);
		assert.equal(other.viewRound.length, 0);

		// 纯内部 COE（external_pool_access = 'none'）：即使是集团范围，也看不到任何候选人或已入职员工的历史面试
		const coe = await queryScope(USER_COE);
		assert.equal(coe.processes.length, 0);
		assert.equal(coe.rounds.length, 0);
		assert.equal(coe.viewProcess.length, 0);
		assert.equal(coe.viewRound.length, 0);
		const empProfileForCoe = await personData(
			{ account: USER_COE },
			"EMP-IV-1",
		);
		assert.ok(empProfileForCoe);
		assert.equal(empProfileForCoe.interviews.length, 0);
	});

	test("catalog.interview 与 catalog.interview_round 查询、否定过滤、条件解释与不干扰经历排序", async () => {
		const passedUnjoined = {
			id: "iv-unjoined",
			label: "历史面试通过未入职且有面评",
			mode: "must" as const,
			from: "person" as const,
			where:
				"exists (select 1 from interview iv where iv.person_id = p.person_id and iv.outcome = :outcome and iv.has_evaluation = :hasEval and iv.summary_text ilike :kw)",
			params: { outcome: "通过未入职", hasEval: "是", kw: "%推理算子%" },
		};
		assert.equal((await compileCondition(passedUnjoined)).ok, true);
		const explained = await explainCondition(passedUnjoined, new Map());
		assert.ok(explained.options.length > 0);
		assert.equal(
			explained.options.some((opt) =>
				opt.rows.some((r) => r.kind === "unclear"),
			),
			false,
		);
		const unjoinedRes = await execute({ conditions: [passedUnjoined] }, null);
		assert.deepEqual(
			unjoinedRes.results.map((r) => r.person.name),
			["季明川"],
		);

		// 按 interview_round 的风险点筛选
		const riskCond = {
			id: "iv-risk",
			label: "历史面评提到薪酬风险",
			mode: "must" as const,
			from: "person" as const,
			where:
				"exists (select 1 from interview_round ir where ir.person_id = p.person_id and ir.risks ilike :risk)",
			params: { risk: "%薪酬%" },
		};
		assert.equal((await compileCondition(riskCond)).ok, true);
		const riskRes = await execute({ conditions: [riskCond] }, null);
		assert.deepEqual(
			riskRes.results.map((r) => r.person.name),
			["季明川"],
		);

		// 否定条件同时要求存在历史面试记录：有面试且从未「未通过」 -> 程若安 + 已入职算法员工（排除季明川）
		const neverFailed = {
			id: "iv-never-failed",
			label: "有历史面试且从未未通过",
			mode: "must" as const,
			from: "person" as const,
			where:
				"exists (select 1 from interview iv where iv.person_id = p.person_id) and not exists (select 1 from interview iv where iv.person_id = p.person_id and iv.outcome = :failed)",
			params: { failed: "未通过" },
		};
		assert.equal((await compileCondition(neverFailed)).ok, true);
		const neverFailedRes = await execute({ conditions: [neverFailed] }, null);
		assert.deepEqual(
			new Set(neverFailedRes.results.map((r) => r.person.name)),
			new Set(["程若安", "已入职算法员工"]),
		);

		// 经历 seek 搭配历史面评筛选时，经历深度与证据只由经历决定，不被面评改动
		const expOnly = await execute(
			{
				conditions: [
					{
						id: "rec-exp",
						label: "做过推荐算法",
						mode: "must",
						from: "experience",
						where: "true",
						seek: { patterns: ["推荐"] },
					},
				],
			},
			null,
		);
		const expWithIv = await execute(
			{
				conditions: [
					{
						id: "rec-exp",
						label: "做过推荐算法",
						mode: "must",
						from: "experience",
						where: "true",
						seek: { patterns: ["推荐"] },
					},
					passedUnjoined,
				],
			},
			null,
		);
		assert.equal(expOnly.order, "evidence");
		assert.equal(expWithIv.order, "evidence");
		const jiWithout = expOnly.results.find((r) => r.person.personId === jiId);
		const jiWith = expWithIv.results.find((r) => r.person.personId === jiId);
		assert.ok(jiWithout && jiWith);
		assert.equal(jiWith.depth, jiWithout.depth);
		assert.deepEqual(jiWith.evidence, jiWithout.evidence);
	});

	test("PersonInterviews / PersonSections / PersonProfile SSR 渲染多轮面评、多次投递与缺失态", async () => {
		const jiProfile = await personData({ account: USER_TECH }, jiId);
		const chengProfile = await personData({ account: USER_TECH }, chengId);
		assert.ok(jiProfile && chengProfile);

		const interviewsHtml = renderToStaticMarkup(
			<PersonInterviews
				items={[...jiProfile.interviews, ...chengProfile.interviews]}
			/>,
		);
		assert.match(interviewsHtml, /不同流程评分不直接横向比较/);
		assert.match(interviewsHtml, /资深推荐与推理算法工程师/);
		assert.match(interviewsHtml, /推荐算法专家/);
		assert.match(interviewsHtml, /通过未入职/);
		assert.match(interviewsHtml, /Offer拒接/);
		assert.match(interviewsHtml, /推荐架构 4\.6/);
		assert.match(interviewsHtml, /推理优化 4\.7/);
		assert.match(interviewsHtml, /风险点 \/ 待确认/);
		assert.match(interviewsHtml, /薪酬预期较高/);
		assert.match(interviewsHtml, /暂无历史面试评价（未采集或当时未面试）/);

		const sectionsHtml = renderToStaticMarkup(
			<Routed url={`/pools/${jiId}`}>
				<PersonSections
					career={<div>履历内容</div>}
					interviews={jiProfile.interviews}
					person={jiProfile.person}
					sources={jiProfile.sources}
					touches={jiProfile.touches}
				/>
			</Routed>,
		);
		assert.match(sectionsHtml, /面试记录 · 2/);
		assert.match(sectionsHtml, /最近面试/);
		assert.match(sectionsHtml, /通过未入职（Offer拒接）/);

		const profileHtml = renderToStaticMarkup(
			<Routed url={`/p/${jiId}`}>
				<PersonProfile
					educations={jiProfile.educations}
					interviews={jiProfile.interviews}
					lists={{ members: [], matches: [] }}
					person={jiProfile.person}
					segments={jiProfile.segments}
					sources={jiProfile.sources}
					touches={jiProfile.touches}
				/>
			</Routed>,
		);
		assert.match(profileHtml, /面试记录 · 2/);
	});
});
