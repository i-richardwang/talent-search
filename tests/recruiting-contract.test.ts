import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { recruitingBatch } from "#/corpus/recruiting-contract";
import {
	educationRowsOf,
	experienceTypeOf,
	periods,
	resumeSchema,
} from "#/ingestion/resume";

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

describe("外部招聘批量导入契约校验", () => {
	test("合法的多段教育与全职/实习/项目经历通过校验并归一化", () => {
		const batch = recruitingBatch(
			{
				candidates: [BASE_CANDIDATE],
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
			},
			"2026-01-15",
		);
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
			() => recruitingBatch({ candidates: [missingMajor] }, "2026-01-15"),
			/candidates 第 1 行缺少契约列：major/,
		);
		assert.throws(
			() =>
				recruitingBatch(
					{ candidates: [BASE_CANDIDATE, BASE_CANDIDATE] },
					"2026-01-15",
				),
			/candidates 第 2 行 candidate_id 重复/,
		);
		assert.throws(
			() =>
				recruitingBatch(
					{
						candidates: [BASE_CANDIDATE],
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
					},
					"2026-01-15",
				),
			/educations 第 1 行 candidate_id 在 candidates 中不存在/,
		);
		assert.throws(
			() =>
				recruitingBatch(
					{
						candidates: [BASE_CANDIDATE],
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
					},
					"2026-01-15",
				),
			/experiences 第 1 行 type 无效/,
		);
	});

	test("拒绝日期倒置、未来经历日期、缺开始日期与非法日历日", () => {
		assert.throws(
			() =>
				recruitingBatch(
					{
						candidates: [BASE_CANDIDATE],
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
					},
					"2026-01-15",
				),
			/experiences 第 1 行 end_date 早于开始日期/,
		);
		assert.throws(
			() =>
				recruitingBatch(
					{
						candidates: [BASE_CANDIDATE],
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
					},
					"2026-01-15",
				),
			/experiences 第 1 行 start_date 不能在未来/,
		);
		assert.throws(
			() =>
				recruitingBatch(
					{
						candidates: [BASE_CANDIDATE],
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
					},
					"2026-01-15",
				),
			/experiences 第 1 行 start_date 不能为空/,
		);
		assert.throws(
			() =>
				recruitingBatch(
					{
						candidates: [BASE_CANDIDATE],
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
					},
					"2026-01-15",
				),
			/educations 第 1 行 end_date 早于开始日期/,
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
		const eds = educationRowsOf(parsed, "2026-01-15");
		assert.equal(eds.length, 1);
		assert.equal(eds[0]?.school, "启衡大学");
		assert.equal(eds[0]?.educationLevel, "硕士");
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
		const eds = educationRowsOf(modern, "2026-01-15");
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
