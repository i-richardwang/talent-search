import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { recruitingBatch } from "#/capabilities/ingestion/recruiting-contract";
import { addSource, OWNER, setup } from "./fixture";

import {
	seedRecruitingScope,
	TECH_ORG,
	USER_COE,
	USER_OTHER,
	USER_TECH,
} from "./recruiting-fixture";

const stop = await setup({ corpusWriter: true });
after(stop);

const { pool } = await import("#/platform/db");
const { catalogSchema } = await import("#/platform/db/catalog-schema");
const { withReadSnapshot } = await import("#/platform/db/snapshot");
const { importRecruitingBatch } = await import(
	"#/capabilities/ingestion/recruiting-import"
);
const { execute, compileCondition } = await import(
	"#/capabilities/search/execute"
);
const { personDetail } = await import("#/capabilities/people/data");
const { explainCondition } = await import("#/capabilities/search/explain");
const { PersonInterviews } = await import("#/components/person-interviews");
const { PersonDetail } = await import("#/components/person-detail");
const { PersonProfilePage } = await import("#/routes/p/$personId");
const { Routed } = await import("../scripts/design-system/preview/routed");

before(async () => {
	await seedRecruitingScope(pool);
	// 入职前的面试记录随当年技术中心导入的那份招聘资料留存。
	const hiredFrom = await addSource({
		personId: "EMP-1",
		kind: "recruiting_batch",
		range: { visibility: "org", orgPath: TECH_ORG },
		parsed: {
			name: "已入职算法员工",
			school: "",
			education: "",
			contacts: { phone: "", email: "", wechat: "" },
			experiences: [],
		},
	});
	const insertedProc = await pool.query<{ id: number }>(
		`insert into interview_process(
			source_id, person_id, external_id, recruitment, job_title, job_seq_l1, job_seq_l2,
			target_level, applied_at, ended_at, outcome, outcome_reason, overall_score, evaluation_missing
		)
		values (
			$1, 'EMP-1', 'EMP-PROC-2023', '社招', '高级算法工程师', '技术', '算法',
			'P7', '2023-05-01', '2023-05-28', '面试通过', '已入职', '4.5/5', false
		)
		returning id`,
		[hiredFrom],
	);
	const empProcId = insertedProc.rows[0]?.id;
	assert.ok(empProcId);
	await pool.query(
		`insert into interview_round(
			process_id, person_id, round_no, round_name, interviewed_at, result, round_score,
			dimension_scores, comment, strengths, weaknesses, risks
		)
		values (
			$1, 'EMP-1', 1, '一面', '2023-05-12', '通过', '4.5/5',
			'{"推荐算法": 4.6}'::jsonb, '入职前技术面评价扎实。', '召回排序基础好', '', ''
		)`,
		[empProcId],
	);
});

describe("历史面试评价全链路", () => {
	const techCandidate = {
		candidate_id: "IV-CAND-01",
		visibility: "org",
		org_path: TECH_ORG,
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
		visibility: "public",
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

	const techExperience = {
		candidate_id: "IV-CAND-01",
		type: "work",
		company: "星澜科技",
		title: "高级推荐算法工程师",
		start_date: "2021-07",
		end_date: "2025-10",
		description: "主导推荐精排与大模型推理加速。",
	};
	const batch1 = recruitingBatch(
		{
			source: "ats",
			candidates: [techCandidate, publicCandidate],
			experiences: [
				techExperience,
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
	const batch2 = recruitingBatch(
		{
			source: "ats",
			candidates: [techCandidate],
			experiences: [techExperience],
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
	before(async () => {
		const first = await importRecruitingBatch(batch1, { actorId: OWNER });
		assert.equal(first.interviews, 2);
		assert.equal(first.interviewRounds, 2);
		jiId = first.people.get("IV-CAND-01") ?? "";
		chengId = first.people.get("IV-CAND-02") ?? "";
		assert.ok(jiId && chengId);

		await importRecruitingBatch(batch2, { actorId: OWNER });
	});

	test("幂等重跑并保留同一候选人多次投递的历史流程", async () => {
		const candidate = {
			...techCandidate,
			candidate_id: "repeat",
			phone: "",
			email: "",
		};
		const cloneForRepeat = (input: typeof batch1) =>
			recruitingBatch(
				{
					source: input.source,
					interview_rounds: input.interviewRounds,
					candidates: [candidate],
					interviews: input.interviews
						.filter((p) => p.candidate_id === techCandidate.candidate_id)
						.map((p) => ({ ...p, candidate_id: candidate.candidate_id })),
					experiences: [],
					educations: [],
				},
				input.asOf,
			);
		await importRecruitingBatch(cloneForRepeat(batch1), { actorId: OWNER });
		const second = cloneForRepeat(batch2);
		await importRecruitingBatch(second, { actorId: OWNER });
		const result = await importRecruitingBatch(second, { actorId: OWNER });
		const repeatId = result.people.get(candidate.candidate_id);
		assert.ok(repeatId);
		const detail = await personDetail("all", repeatId);
		assert.ok(detail);
		assert.equal(detail.interviews.length, 2);
		assert.deepEqual(
			detail.interviews.map((iv) => iv.outcome),
			["通过未入职", "未通过"],
		);
		assert.equal(detail.interviews[0]?.rounds.length, 1);
		assert.equal(detail.interviews[1]?.rounds.length, 2);
		await pool.query("delete from person where person_id=$1", [repeatId]);
	});

	test("严格 RLS 隔离：可见范围内可见、未开通外部人才库/COE 不可见、已入职员工对开通者只读可见", async () => {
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

		const tech = await queryScope(USER_TECH);
		assert.equal(tech.processes.length, 4);
		assert.equal(tech.rounds.length, 4);
		assert.equal(tech.viewProcess.length, 4);
		assert.equal(tech.viewRound.length, 4);
		assert.ok(tech.processes.some((r) => r.person_id === "EMP-1"));

		const empProfileForTech = await personDetail(
			{ account: USER_TECH },
			"EMP-1",
		);
		assert.equal(empProfileForTech?.interviews.length, 1);
		assert.equal(empProfileForTech?.interviews[0]?.outcome, "面试通过");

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

		const coe = await queryScope(USER_COE);
		assert.equal(coe.processes.length, 0);
		assert.equal(coe.rounds.length, 0);
		assert.equal(coe.viewProcess.length, 0);
		assert.equal(coe.viewRound.length, 0);
		const empProfileForCoe = await personDetail({ account: USER_COE }, "EMP-1");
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
				"exists (select 1 from interview iv where iv.person_id = p.person_id and iv.outcome = :outcome and iv.has_evaluation = :hasEval and exists (select 1 from interview_round ir where ir.process_id = iv.id and ir.comment ilike :kw))",
			params: { outcome: "通过未入职", hasEval: "是", kw: "%推理算子%" },
		};
		assert.equal((await compileCondition(passedUnjoined)).ok, true);
		const explained = await explainCondition(passedUnjoined, new Map());
		assert.match(JSON.stringify(explained.options), /推理算子/);
		assert.doesNotMatch(JSON.stringify(explained.options), /unclear/);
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

	test("PersonInterviews / PersonDetail / 完整档案 SSR 渲染多轮面评、多次投递与缺失态", async () => {
		const jiProfile = await personDetail({ account: USER_TECH }, jiId);
		const chengProfile = await personDetail({ account: USER_TECH }, chengId);
		assert.ok(jiProfile && chengProfile);

		const interviewsHtml = renderToStaticMarkup(
			<PersonInterviews
				items={[...jiProfile.interviews, ...chengProfile.interviews]}
			/>,
		);
		assert.doesNotMatch(interviewsHtml, /不同流程评分不直接横向比较/);
		assert.match(interviewsHtml, /资深推荐与推理算法工程师/);
		assert.match(interviewsHtml, /推荐算法专家/);
		assert.match(interviewsHtml, /通过未入职/);
		assert.match(interviewsHtml, /Offer拒接/);
		assert.match(interviewsHtml, /推荐架构 4\.6/);
		assert.match(interviewsHtml, /推理优化 4\.7/);
		assert.match(interviewsHtml, /风险点 \/ 待确认/);
		assert.match(interviewsHtml, /薪酬预期较高/);
		assert.match(interviewsHtml, /暂无历史面试评价（未采集或当时未面试）/);

		const data = { ...jiProfile, lists: { members: [], matches: [] } };
		const detailHtml = renderToStaticMarkup(
			<Routed url={`/candidates/${jiId}`}>
				<PersonDetail data={data} today="2026-12-03" />
			</Routed>,
		);
		assert.match(detailHtml, /面试记录/);
		assert.doesNotMatch(detailHtml, /面试记录 · \d/);
		assert.doesNotMatch(detailHtml, /最近面试/);

		const profileHtml = renderToStaticMarkup(
			<Routed url={`/p/${jiId}`}>
				<PersonProfilePage data={data} today="2026-12-03" />
			</Routed>,
		);
		assert.match(profileHtml, /面试记录/);
		assert.doesNotMatch(profileHtml, /面试记录 · \d/);
	});
	test("仅补面评与流程更新保留教育、经历和轮次，旧结论不覆盖，显式空表清空", async () => {
		const candidate = {
			...techCandidate,
			candidate_id: "partial",
			email: "",
			phone: "",
		};
		const input = { source: "ats", candidates: [candidate] };
		const baseline = batch2.interviews[0],
			round = batch2.interviewRounds[0];
		assert.ok(baseline && round);
		const process = {
			...baseline,
			candidate_id: "partial",
			overall_score: "",
			evaluation_missing: false,
		};
		const initial = recruitingBatch(
			{
				...input,
				educations: [
					{
						candidate_id: "partial",
						school: "合成大学",
						major: "数学",
						education_level: "硕士",
						school_tier: "",
						overseas_educated: null,
						start_date: "2020",
						end_date: "2023",
						graduation_year: 2023,
					},
				],
				experiences: [
					{
						candidate_id: "partial",
						company: "示例公司",
						type: "work",
						title: "研究员",
						start_date: "2023-06",
						end_date: "2025-10",
						description: "合成经历",
					},
				],
			},
			"2026-01-01",
		);
		const result = await importRecruitingBatch(initial, { actorId: OWNER });
		const id = result.people.get("partial");
		assert.ok(id);
		const sections = async () =>
			(
				await pool.query(
					`select parsed->'educations' as education, parsed->'experiences' as experiences,
			(select jsonb_agg(to_jsonb(ed)) from person_education ed where ed.person_id=s.person_id) as stages,
			(select jsonb_agg(to_jsonb(e)) from experience e where e.source_id=s.id) as edges
			from profile_source s where s.person_id=$1`,
					[id],
				)
			).rows[0];
		const saved = await sections();
		const save = (
			day: string,
			change: Partial<typeof process>,
			rounds?: typeof batch2.interviewRounds,
		) =>
			importRecruitingBatch(
				recruitingBatch(
					{
						...input,
						interviews: [{ ...process, ...change }],
						interview_rounds: rounds,
					},
					day,
				),
				{ actorId: OWNER },
			);
		await save("2026-01-02", {}, [round]);
		const original = (await personDetail("all", id))?.interviews[0]?.rounds;
		assert.equal(original?.length, 1);
		await save("2026-01-04", { outcome: "已完结" });
		await save("2026-01-03", { outcome: "待定" }, []);
		let current = (await personDetail("all", id))?.interviews[0];
		assert.equal(current?.outcome, "已完结");
		assert.equal(current?.evaluationMissing, false);
		assert.deepEqual(current?.rounds, original);
		assert.deepEqual(await sections(), saved);
		const flags = async () =>
			withReadSnapshot(
				"all",
				async (c) =>
					(
						await c.query(
							`select has_evaluation, evaluation_missing from "${catalogSchema()}".interview where person_id=$1`,
							[id],
						)
					).rows[0],
			);
		assert.deepEqual(await flags(), {
			has_evaluation: "是",
			evaluation_missing: "否",
		});
		await save(
			"2026-01-05",
			{ evaluation_missing: true, overall_score: "4/5" },
			[],
		);
		current = (await personDetail("all", id))?.interviews[0];
		assert.ok(current && current.rounds.length === 0);
		assert.deepEqual(await flags(), {
			has_evaluation: "是",
			evaluation_missing: "是",
		});
		const html = renderToStaticMarkup(<PersonInterviews items={[current]} />);
		assert.match(html, /部分评价缺失/);
		assert.doesNotMatch(html, /暂无历史面试评价/);
		await save("2026-01-06", {}, []);
		assert.deepEqual(await flags(), {
			has_evaluation: "否",
			evaluation_missing: "是",
		});
		await importRecruitingBatch(
			recruitingBatch(
				{ ...input, educations: [], experiences: [] },
				"2026-01-07",
			),
			{ actorId: OWNER },
		);
		assert.deepEqual(await sections(), {
			education: [],
			experiences: [],
			stages: null,
			edges: null,
		});
		await pool.query("delete from person where person_id=$1", [id]);
	});

	test("同一个人换了候选人编号再投递：两批资料各带各的面试记录，删掉一批不动另一批", async () => {
		const recorded = async () =>
			(
				await pool.query<{ batch_key: string; active: boolean; ids: string[] }>(
					`select s.batch_key, s.active,
						array(select p.external_id from interview_process p where p.source_id = s.id order by 1) as ids
					from profile_source s where s.person_id = $1 and s.source_kind = 'recruiting_batch'
					order by s.captured_at, s.seq`,
					[jiId],
				)
			).rows;
		const [earlier] = await recorded();
		assert.ok(earlier && earlier.ids.length > 0);
		const reapplied = await importRecruitingBatch(
			recruitingBatch(
				{
					source: "ats",
					candidates: [{ ...techCandidate, candidate_id: "IV-CAND-01-再投" }],
					experiences: [{ ...techExperience, candidate_id: "IV-CAND-01-再投" }],
					interviews: [
						{
							...batch2.interviews[0],
							process_id: "PROC-2026-03",
							candidate_id: "IV-CAND-01-再投",
						},
					],
					interview_rounds: [
						{ ...batch2.interviewRounds[0], process_id: "PROC-2026-03" },
					],
				},
				"2026-02-01",
			),
			{ actorId: OWNER },
		);
		assert.equal(reapplied.people.get("IV-CAND-01-再投"), jiId);
		assert.deepEqual(await recorded(), [
			{ ...earlier, active: false },
			{
				batch_key: "ats:IV-CAND-01-再投",
				active: true,
				ids: ["ats:PROC-2026-03"],
			},
		]);
		assert.equal(
			(await personDetail("all", jiId))?.interviews.length,
			earlier.ids.length + 1,
		);

		const { removeSource } = await import("#/capabilities/pool/candidates");
		const {
			rows: [latest],
		} = await pool.query<{ id: string }>(
			"select id from profile_source where person_id = $1 and batch_key = 'ats:IV-CAND-01-再投'",
			[jiId],
		);
		assert.ok(latest);
		await removeSource(OWNER, latest.id);
		assert.deepEqual(await recorded(), [{ ...earlier, active: true }]);
		assert.deepEqual(
			(await personDetail("all", jiId))?.interviews
				.map((iv) => iv.rounds.length)
				.reduce((sum, rounds) => sum + rounds, 0),
			(
				await pool.query("select from interview_round where person_id = $1", [
					jiId,
				])
			).rowCount,
		);
	});
});
