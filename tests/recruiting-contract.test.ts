import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { recruitingBatch } from "#/capabilities/ingestion/recruiting-contract";
import {
	educationSegmentsOf,
	educationSummary,
	experienceDates,
	experienceTypeOf,
	periods,
	type Resume,
	resumeSchema,
} from "#/kernel/resume";

const BASE_CANDIDATE = {
	candidate_id: "C-1001",
	pool: "技术储备池",
	name: "林清川",
	recruitment: "校招",
	education_level: "硕士",
	school: "启衡大学",
	major: "计算机科学与技术",
	graduation_year: 2026,
	school_tier: "985",
	overseas_educated: false,
	phone: "13800001001",
	email: "lin@example.test",
	wechat: "",
};

function parseBatch(tables: Partial<Parameters<typeof recruitingBatch>[0]>) {
	return recruitingBatch(
		{ source: "ats", candidates: [BASE_CANDIDATE], ...tables },
		"2026-01-15",
	);
}

describe("外部招聘批量导入契约校验", () => {
	test("合法的多段教育与全职/实习/项目经历通过校验并归一化", () => {
		const batch = parseBatch({
			educations: [
				{
					candidate_id: "C-1001",
					school: "启衡大学",
					major: "计算机科学与技术",
					education_level: "硕士",
					school_tier: "985",
					overseas_educated: false,
					start_date: "2023-09",
					end_date: "2026-06",
					graduation_year: 2026,
				},
				{
					candidate_id: "C-1001",
					school: "明德大学",
					major: "软件工程",
					education_level: "本科",
					school_tier: "985",
					overseas_educated: false,
					start_date: "2019-09",
					end_date: "2023-06",
					graduation_year: "",
				},
			],
			experiences: [
				{
					candidate_id: "C-1001",
					type: "internship",
					company: "云枢智能",
					title: "大模型算法实习生",
					start_date: "2025-05",
					end_date: "2025-11",
					description: "参与大模型推理加速研发。",
				},
				{
					candidate_id: "C-1001",
					type: "project",
					company: "",
					title: "开源推理引擎项目作者",
					start_date: "2024-03",
					end_date: "2025-04",
					description: "独立实现量化推理算子。",
				},
			],
		});
		assert.equal(batch.candidates.length, 1);
		assert.equal(batch.educations.length, 2);
		assert.equal(batch.educations[1]?.graduation_year, 2023);
		assert.equal(batch.educations[0]?.end_date, "2026-06-30");
		assert.deepEqual(
			batch.experiences.map((e) => e.type),
			["internship", "project"],
		);
		assert.equal(batch.experiences[0]?.start_date, "2025-05-01");
		assert.equal(batch.experiences[0]?.end_date, "2025-11-30");
	});

	test("缺少契约列、重复 candidate_id、孤立引用均报清表名/行号/列名", () => {
		const { major: _, ...missingMajor } = BASE_CANDIDATE;
		assert.throws(
			() =>
				recruitingBatch(
					{ source: "ats", candidates: [missingMajor] },
					"2026-01-15",
				),
			/candidates 第 1 行缺少契约列：major/,
		);
		assert.throws(
			() =>
				recruitingBatch(
					{ source: "ats", candidates: [BASE_CANDIDATE, BASE_CANDIDATE] },
					"2026-01-15",
				),
			/candidates 第 2 行 candidate_id 重复/,
		);
		assert.throws(
			() =>
				parseBatch({
					educations: [
						{
							candidate_id: "NO-SUCH",
							school: "启衡大学",
							major: "计算机",
							education_level: "本科",
							school_tier: "985",
							overseas_educated: false,
							start_date: "2019-09",
							end_date: "2023-06",
							graduation_year: 2023,
						},
					],
				}),
			/educations 第 1 行 candidate_id 在 candidates 中不存在/,
		);
		assert.throws(
			() =>
				parseBatch({
					experiences: [
						{
							candidate_id: "C-1001",
							type: "freelance",
							company: "星澜科技",
							title: "算法工程师",
							start_date: "2024-01",
							end_date: "2024-06",
							description: "",
						},
					],
				}),
			/experiences 第 1 行 type 无效/,
		);
	});

	test("拒绝日期倒置、未来经历日期、缺开始日期与非法日历日", () => {
		assert.throws(
			() =>
				parseBatch({
					experiences: [
						{
							candidate_id: "C-1001",
							type: "work",
							company: "星澜科技",
							title: "算法工程师",
							start_date: "2025-06",
							end_date: "2025-01",
							description: "",
						},
					],
				}),
			/experiences 第 1 行 end_date 早于开始日期/,
		);
		assert.throws(
			() =>
				parseBatch({
					experiences: [
						{
							candidate_id: "C-1001",
							type: "work",
							company: "星澜科技",
							title: "算法工程师",
							start_date: "2026-03-01",
							end_date: "",
							description: "",
						},
					],
				}),
			/experiences 第 1 行 start_date 日期不能在未来/,
		);
		assert.throws(
			() =>
				parseBatch({
					experiences: [
						{
							candidate_id: "C-1001",
							type: "work",
							company: "星澜科技",
							title: "算法工程师",
							start_date: "",
							end_date: "2025-06",
							description: "",
						},
					],
				}),
			/experiences 第 1 行 start_date 不能为空/,
		);
		assert.throws(
			() =>
				parseBatch({
					educations: [
						{
							candidate_id: "C-1001",
							school: "启衡大学",
							major: "计算机",
							education_level: "本科",
							school_tier: "985",
							overseas_educated: false,
							start_date: "2023-09",
							end_date: "2022-06",
							graduation_year: 2022,
						},
					],
				}),
			/educations 第 1 行 end_date 早于开始日期/,
		);
	});

	test("省略子表、显式空表和无效输入分别处理", () => {
		assert.equal(parseBatch({}).hasExperiences, false);
		assert.equal(parseBatch({ experiences: [] }).hasExperiences, true);
		for (const key of [
			"candidates",
			"experiences",
			"educations",
			"interview_rounds",
		])
			assert.throws(
				() => parseBatch(JSON.parse(`{"${key}":null}`)),
				new RegExp(`${key} 须为行数组`),
			);
	});
	test("错误只指出表、行、列和原因", () => {
		const privateValue = "private-identity@example.test";
		for (const column of [
			"education_level",
			"graduation_year",
			"overseas_educated",
		]) {
			assert.throws(
				() =>
					parseBatch({
						candidates: [{ ...BASE_CANDIDATE, [column]: privateValue }],
					}),
				(error: Error) =>
					error.message.includes(`candidates 第 1 行 ${column}`) &&
					!error.message.includes(privateValue),
			);
		}
	});
	test("历史面试流程与轮次校验：忽略面试官字段、显式缺失标记与非法值拒绝", () => {
		const baseProcess = {
			process_id: "P-101",
			candidate_id: "C-1001",
			recruitment: "校招",
			job_title: "大模型算法工程师",
			job_seq_l1: "技术",
			job_seq_l2: "算法",
			target_level: "P6",
			applied_at: "2025-09-01",
			ended_at: "2025-10-15",
			outcome: "通过未入职",
			outcome_reason: "HC冻结",
			overall_score: "4.6/5",
			evaluation_missing: false,
			interviewer_name: "绝不可入库",
			interviewer_emp_id: "E99999",
		};
		const baseRound = {
			process_id: "P-101",
			round_no: 1,
			round_name: "一面",
			interviewed_at: "2025-09-10",
			result: "通过",
			round_score: "4.7/5",
			dimension_scores: { 算法基础: 4.8, 工程能力: "优秀" },
			comment: "基础扎实，系统分析清晰。",
			strengths: "推理优化经验深入",
			weaknesses: "",
			risks: "需确认到岗时间",
			interviewer: "不可保存",
			interviewer_email: "secret@example.test",
		};
		const emptyProcess = {
			...baseProcess,
			process_id: "P-102",
			outcome: "未面试",
			outcome_reason: "候选人暂缓",
			overall_score: "",
			evaluation_missing: false,
		};

		const raw = {
			source: " ats ",
			candidates: [BASE_CANDIDATE],
			interviews: [baseProcess],
		};
		assert.throws(() => recruitingBatch({ ...raw, source: "  " }), /source/);
		for (const day of ["2026-02-30", "2026-03-01"])
			assert.throws(
				() => recruitingBatch(raw, day, "2026-02-28"),
				/日期不存在|不能在未来/,
			);
		for (const interviewed_at of ["2025-08", "2025-11"])
			assert.throws(
				() =>
					recruitingBatch(
						{ ...raw, interview_rounds: [{ ...baseRound, interviewed_at }] },
						"2026-01-15",
					),
				/interviewed_at/,
			);
		assert.doesNotThrow(() =>
			recruitingBatch(
				{
					...raw,
					interview_rounds: [{ ...baseRound, interviewed_at: "2025-09" }],
				},
				"2026-01-15",
			),
		);
		for (const contact of [
			{ phone: `+86 ${BASE_CANDIDATE.phone}`, email: "" },
			{ email: BASE_CANDIDATE.email.toUpperCase(), phone: "" },
		])
			assert.throws(
				() =>
					recruitingBatch({
						...raw,
						candidates: [
							BASE_CANDIDATE,
							{ ...BASE_CANDIDATE, ...contact, candidate_id: "another" },
						],
					}),
				/共用联系方式/,
			);
		for (const key of [
			"面试官姓名",
			"reviewer_id",
			"员工编号",
			"手机号",
			"interviewerEmail",
		])
			assert.throws(
				() =>
					recruitingBatch({
						...raw,
						interview_rounds: [
							{ ...baseRound, dimension_scores: { [key]: "私密标识" } },
						],
					}),
				(error: Error) =>
					error.message.includes("dimension_scores") &&
					!error.message.includes("私密标识"),
			);
		const privateText =
			"面试官：示例甲；评审人：示例乙；考官：示例丙；Interviewer: Test Reviewer；评估扎实。id@private.test，13900012345，微信号：wx_private；工号：E10000";
		const clean = recruitingBatch({
			...raw,
			interviews: [
				{
					...baseProcess,
					outcome_reason: privateText,
					overall_score: "4/5；Reviewer_Name: Test Reviewer",
				},
			],
			interview_rounds: [
				{
					...baseRound,
					round_name: "一面；面试官姓名：示例甲",
					round_score: "4/5；工号：E10000",
					comment: privateText,
					strengths: privateText,
					weaknesses: privateText,
					risks: privateText,
					dimension_scores: { 有效: 0, 空白: "  ", 附注: "面试官：示例甲" },
				},
			],
		});
		assert.equal(clean.source, "ats");
		assert.deepEqual(clean.interviewRounds[0]?.dimension_scores, { 有效: 0 });
		for (const field of [
			clean.interviews[0]?.outcome_reason,
			...(["comment", "strengths", "weaknesses", "risks"] as const).map(
				(key) => clean.interviewRounds[0]?.[key],
			),
		]) {
			assert.match(field ?? "", /评估扎实/);
			assert.doesNotMatch(
				field ?? "",
				/示例[甲乙丙]|Reviewer|面试官|考官|评审人|private|E10000|13900012345/,
			);
		}

		for (const field of [
			clean.interviews[0]?.overall_score,
			clean.interviewRounds[0]?.round_score,
		])
			assert.equal(field, "4/5");
		assert.equal(clean.interviewRounds[0]?.round_name, "一面");
		const batch = recruitingBatch(
			{
				source: "ats",
				candidates: [BASE_CANDIDATE],
				interviews: [baseProcess, emptyProcess],
				interview_rounds: [baseRound],
			},
			"2026-01-15",
		);
		assert.equal(batch.interviews.length, 2);
		assert.equal(batch.interviewRounds.length, 1);
		assert.equal(batch.interviews[0]?.evaluation_missing, false);
		assert.equal(batch.interviews[1]?.evaluation_missing, true);
		assert.equal(
			"interviewer_name" in (batch.interviews[0] as Record<string, unknown>),
			false,
		);
		assert.equal(
			"interviewer" in (batch.interviewRounds[0] as Record<string, unknown>),
			false,
		);
		assert.deepEqual(batch.interviewRounds[0]?.dimension_scores, {
			算法基础: 4.8,
			工程能力: "优秀",
		});

		const blankRoundBatch = recruitingBatch(
			{
				source: "ats",
				candidates: [BASE_CANDIDATE],
				interviews: [{ ...baseProcess, overall_score: "" }],
				interview_rounds: [
					{
						...baseRound,
						round_score: "",
						dimension_scores: {},
						comment: "",
						strengths: "",
						weaknesses: "",
						risks: "",
					},
				],
			},
			"2026-01-15",
		);
		assert.equal(blankRoundBatch.interviews[0]?.evaluation_missing, true);
		assert.equal(blankRoundBatch.interviewRounds[0]?.dimension_scores, null);

		assert.throws(
			() =>
				recruitingBatch(
					{
						source: "ats",
						candidates: [BASE_CANDIDATE],
						interviews: [{ ...baseProcess, candidate_id: "MISSING" }],
					},
					"2026-01-15",
				),
			/interviews 第 1 行 candidate_id 在 candidates 中不存在/,
		);
		assert.throws(
			() =>
				recruitingBatch(
					{
						source: "ats",
						candidates: [BASE_CANDIDATE],
						interviews: [baseProcess, baseProcess],
					},
					"2026-01-15",
				),
			/interviews 第 2 行 process_id 重复/,
		);
		assert.throws(
			() =>
				recruitingBatch(
					{
						source: "ats",
						candidates: [BASE_CANDIDATE],
						interviews: [baseProcess],
						interview_rounds: [{ ...baseRound, process_id: "NO-PROC" }],
					},
					"2026-01-15",
				),
			/interview_rounds 第 1 行 process_id 在 interviews 中不存在/,
		);
		assert.throws(
			() =>
				recruitingBatch(
					{
						source: "ats",
						candidates: [BASE_CANDIDATE],
						interviews: [baseProcess],
						interview_rounds: [baseRound, baseRound],
					},
					"2026-01-15",
				),
			/interview_rounds 第 2 行 round_no 在同一流程中重复/,
		);
		assert.throws(
			() =>
				recruitingBatch(
					{
						source: "ats",
						candidates: [BASE_CANDIDATE],
						interviews: [baseProcess],
						interview_rounds: [{ ...baseRound, round_no: 0 }],
					},
					"2026-01-15",
				),
			/interview_rounds 第 1 行 round_no 须为正整数/,
		);
		assert.throws(
			() =>
				recruitingBatch(
					{
						source: "ats",
						candidates: [BASE_CANDIDATE],
						interviews: [
							{
								...baseProcess,
								applied_at: "2025-10-20",
								ended_at: "2025-10-01",
							},
						],
					},
					"2026-01-15",
				),
			/interviews 第 1 行 ended_at 早于投递日期/,
		);
		assert.throws(
			() =>
				recruitingBatch(
					{
						source: "ats",
						candidates: [BASE_CANDIDATE],
						interviews: [baseProcess],
						interview_rounds: [{ ...baseRound, interviewed_at: "2026-05-01" }],
					},
					"2026-01-15",
				),
			/interview_rounds 第 1 行 interviewed_at 日期不能在未来/,
		);
		assert.throws(
			() =>
				recruitingBatch(
					{
						source: "ats",
						candidates: [BASE_CANDIDATE],
						interviews: [baseProcess],
						interview_rounds: [
							{ ...baseRound, dimension_scores: { 嵌套: { a: 1 } } },
						],
					},
					"2026-01-15",
				),
			/interview_rounds 第 1 行 dimension_scores/,
		);
		assert.throws(
			() =>
				recruitingBatch(
					{
						source: "ats",
						candidates: [BASE_CANDIDATE],
						interviews: [baseProcess],
						interview_rounds: [{ ...baseRound, dimension_scores: [1, 2] }],
					},
					"2026-01-15",
				),
			/interview_rounds 第 1 行 dimension_scores/,
		);
		const { risks: _, ...missingRisks } = baseRound;
		assert.throws(
			() =>
				recruitingBatch(
					{
						source: "ats",
						candidates: [BASE_CANDIDATE],
						interviews: [baseProcess],
						interview_rounds: [missingRisks],
					},
					"2026-01-15",
				),
			/interview_rounds 第 1 行缺少契约列：risks/,
		);
	});
});

describe("简历解析 schema 向后兼容性", () => {
	test("旧版 parsed JSON 缺少新字段时正常解析并默认经历类型为 work", () => {
		const legacy = {
			name: "陈旧版",
			school: "启衡大学",
			education: "硕士",
			contacts: { phone: "13800000001", email: "", wechat: "" },
			experiences: [
				{
					company: "星澜科技",
					title: "算法工程师",
					description: "负责推荐召回。",
					start: "2022-07",
					end: "2025-06",
				},
			],
		};
		const parsed = resumeSchema.parse(legacy);
		assert.equal(parsed.major, undefined);
		assert.equal(parsed.graduationYear, undefined);
		assert.equal(parsed.recruitment, undefined);
		const firstExp = parsed.experiences[0];
		assert.ok(firstExp);
		assert.equal(experienceTypeOf(firstExp), "work");
		const work = periods(parsed, "2026-01-15");
		assert.equal(work[0]?.experienceType, "work");
		assert.deepEqual(educationSegmentsOf(parsed), []);
		assert.equal(parsed.school, "启衡大学");
		assert.equal(parsed.education, "硕士");
	});

	test("同档学历取毕业较晚的一段，删除后摘要跟随剩余教育", () => {
		const stage = {
			school: "乙校",
			education: "硕士" as const,
			major: "数学",
			start: "",
			end: "2025-06",
			schoolTier: "",
			overseas: false,
		};
		const older = { ...stage, school: "甲校", end: "2023-06", major: "" };
		const summary = educationSummary(
			{ school: "甲校", education: "硕士", major: "物理" },
			[older, stage],
		);
		assert.equal(summary.school, "乙校");
		assert.equal(summary.major, "数学");
		assert.equal(summary.graduationYear, 2025);
		const remaining = educationSummary({ school: "", education: "" }, [older]);
		assert.equal(remaining.school, "甲校");
		assert.equal(remaining.major, "");
		assert.equal(remaining.graduationYear, 2023);
	});
	test("新版 parsed JSON 支持多段教育与项目/实习经历类型", () => {
		const modern = resumeSchema.parse({
			name: "林新版",
			school: "明德大学",
			major: "人工智能",
			graduationYear: 2026,
			recruitment: "校招",
			education: "硕士",
			educations: [
				{
					school: "明德大学",
					major: "人工智能",
					education: "硕士",
					schoolTier: "985",
					overseas: false,
					start: "2023-09",
					end: "2026-06",
				},
				{
					school: "启衡大学",
					major: "计算机科学与技术",
					education: "本科",
					schoolTier: "985",
					overseas: false,
					start: "2019-09",
					end: "2023-06",
				},
			],
			contacts: { phone: "", email: "new@example.test", wechat: "" },
			experiences: [
				{
					type: "internship",
					company: "云枢智能",
					title: "大模型实习生",
					description: "负责推理优化。",
					start: "2025-06",
					end: "2025-11",
				},
				{
					type: "project",
					company: "",
					title: "开源评测工具",
					description: "独立开发评测框架。",
					start: "2024-09",
					end: "2025-05",
				},
			],
		});
		const eds = educationSegmentsOf(modern);
		assert.equal(eds.length, 2);
		assert.equal(eds[0]?.graduationYear, 2026);
		assert.equal(eds[1]?.graduationYear, 2023);
		const work = periods(modern, "2026-01-15");
		assert.deepEqual(
			work.map((w) => w.experienceType),
			["internship", "project"],
		);
	});
});

test("简历核对与发布用同一个采集日和起止日期规则", () => {
	const capturedOn = "2024-03-12";
	const resume: Resume = {
		name: "合成候选人",
		school: "",
		education: "",
		contacts: { phone: "", email: "", wechat: "" },
		experiences: [],
	};
	for (const [start, end, field, expected] of [
		["", "至今", "start", "请填写开始日期"],
		["2024-01", "", "end", "请填写结束日期，仍在职的标为「至今」"],
		["2024-01", "2024-04", "end", "日期不能在未来"],
		["2024-02", "2024-01", "end", "结束日期早于开始日期"],
	] as const) {
		const job = { start, end, company: "", title: "合成岗位", description: "" };
		const edited = { ...resume, experiences: [job] };
		assert.equal(experienceDates(job, capturedOn)[field].error, expected);
		assert.throws(() => periods(edited, capturedOn), {
			message: `第 1 段：${expected}`,
		});
	}
	const incomplete = {
		start: "",
		end: "至今",
		company: "",
		title: "合成岗位",
		description: "",
	};
	assert.deepEqual(
		periods({ ...resume, experiences: [incomplete] }, capturedOn, "draft"),
		[],
	);
	const valid = { ...incomplete, start: "2024-01", end: "2024-03" };
	assert.equal(
		periods({ ...resume, experiences: [valid] }, capturedOn)[0]?.endDate,
		capturedOn,
	);
});
