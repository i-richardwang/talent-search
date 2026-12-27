import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
	type RawRow,
	type SourceData,
	sourceData,
} from "#/capabilities/corpus/contract";
import { build, UNEMPLOYED } from "#/capabilities/corpus/pipeline";

const AS_OF = new Date("2024-06-30T00:00:00Z");

const PERSON = {
	emp_id: "E1",
	name: "某人",
	hire_date: "2020-01-01",
	education_level: "",
	school: "",
	school_tier: "",
	overseas_educated: null,
	recruitment: "",
};
const ASSIGNMENT = {
	emp_id: "E1",
	start_date: "2020-01-01",
	end_date: "",
	department: "部门",
	department_path: "公司/中心/部门",
	title: "岗位",
	level: "P6",
	seq_l1: "技术",
	seq_l2: "后端开发",
	seq_l3: "",
	segment_key: "K1",
};
const EXTERNAL = {
	emp_id: "E1",
	start_date: "2018-01-01",
	end_date: "",
	company: "某公司",
	title: "工程师",
	description: "",
	company_tag: "",
	nature: "",
	unemployed: false,
};

const LEVELS = [
	{ level: "P6", band: "中级", rank: "6" },
	{ level: "P7", band: "高级", rank: "7" },
];

const STREAMS = [
	{ stream: "perf", kind: "rating", label: "绩效", period: "半年", notes: "" },
	{ stream: "hipo", kind: "status", label: "高潜", period: "", notes: "" },
];
const SCALES = [
	{ stream: "perf", value: "B", rank: "2" },
	{ stream: "perf", value: "A", rank: "4" },
];
const RECORD = {
	emp_id: "E1",
	stream: "perf",
	period_start: "2023-01-01",
	period_end: "2023-06-30",
	value: "A",
	recorded_at: "",
};

function source(rows: {
	people?: Partial<typeof PERSON>[];
	assignments?: Partial<typeof ASSIGNMENT>[];
	external?: Partial<typeof EXTERNAL>[];
	levels?: { level: string; band: string; rank: string }[];
	streams?: RawRow[];
	scales?: RawRow[];
	records?: Partial<typeof RECORD>[];
	industries?: RawRow[];
	companies?: RawRow[];
	companyIndustries?: RawRow[];
	companyCircles?: RawRow[];
	companyAliases?: RawRow[];
}): SourceData {
	return sourceData({
		employees: (rows.people ?? [{}]).map(
			(row): RawRow => ({ ...PERSON, ...row }),
		),
		assignments: (rows.assignments ?? []).map(
			(row): RawRow => ({ ...ASSIGNMENT, ...row }),
		),
		external: (rows.external ?? []).map(
			(row): RawRow => ({ ...EXTERNAL, ...row }),
		),
		sequences: [],
		levels: rows.levels ?? LEVELS,
		streams: rows.streams ?? STREAMS,
		scales: rows.scales ?? SCALES,
		records: (rows.records ?? []).map((row): RawRow => ({ ...RECORD, ...row })),
		industries: rows.industries,
		companies: rows.companies,
		companyIndustries: rows.companyIndustries,
		companyCircles: rows.companyCircles,
		companyAliases: rows.companyAliases,
	});
}

function run(rows: Parameters<typeof source>[0]) {
	const said: string[] = [];
	const out = build(source(rows), (line) => said.push(line), AS_OF);
	return { ...out, said: said.join("\n") };
}

const internal = (rows: ReturnType<typeof run>) =>
	rows.experience.filter((row) => row.kind === "internal");
const external = (rows: ReturnType<typeof run>) =>
	rows.experience.filter((row) => row.kind === "external");

describe("公司内经历", () => {
	for (const [field, value] of Object.entries({
		level: "P7",
		seq_l2: "算法",
		department_path: "公司/新中心/部门",
	})) {
		test(`同一任职的 ${field} 变化保留分段与当前信息`, () => {
			const out = run({
				assignments: [
					{ start_date: "2020-01-01", end_date: "2021-12-31" },
					{ start_date: "2022-01-01", [field]: value },
				],
			});
			assert.equal(internal(out).length, 2);
			assert.equal(
				internal(out)[1]?.[field as "level" | "seq_l2" | "department_path"],
				value,
			);
			if (field === "level") {
				assert.equal(out.employee[0]?.cur_level, "P7");
				assert.equal(out.employee[0]?.cur_level_band, "高级");
			}
		});
	}
	test("非法区间拒绝并报告数量", () => {
		const out = run({
			people: [
				{ emp_id: "E1" },
				{ emp_id: "E2" },
				{ emp_id: "E3" },
				{ emp_id: "E4" },
			],
			assignments: [
				{ emp_id: "E1", start_date: "2020-01-01" },
				{ emp_id: "E2", start_date: "" },
				{ emp_id: "E3", start_date: "2030-01-01" },
				{ emp_id: "E4", start_date: "2020-05-01", end_date: "2020-01-01" },
			],
		});

		assert.deepEqual(
			internal(out).map((row) => row.emp_id),
			["E1"],
		);
		assert.match(out.said, /缺少开始日期 1 段，已拒绝导入/);
		assert.match(out.said, /生效日在未来 1 段，已拒绝导入/);
		assert.match(out.said, /日期倒置 1 段，已拒绝导入/);
	});

	test("读不懂的结束日被拒绝，不会变成「至今」", () => {
		const out = run({
			people: [{ emp_id: "E1" }, { emp_id: "E2" }],
			assignments: [
				{ emp_id: "E1", start_date: "2020-01-01", end_date: "not-a-date" },
				{ emp_id: "E2", start_date: "2020-01-01" },
			],
		});

		assert.deepEqual(
			internal(out).map((row) => row.emp_id),
			["E2"],
		);
		assert.match(out.said, /日期格式无效 1 段，已拒绝导入/);
	});

	test("结束日晚于今天也是脏数据", () => {
		const out = run({
			people: [{ emp_id: "E1" }, { emp_id: "E2" }],
			assignments: [
				{ emp_id: "E1", start_date: "2020-01-01", end_date: "2030-01-01" },
				{ emp_id: "E2", start_date: "2020-01-01", end_date: "2024-06-30" },
			],
		});

		assert.deepEqual(
			internal(out).map((row) => row.emp_id),
			["E2"],
		);
		assert.match(out.said, /结束日在未来 1 段，已拒绝导入/);
	});

	test("同一个 key 的相邻段合并，时长按合并后的区间重算", () => {
		const out = run({
			assignments: [
				{ start_date: "2024-01-01", end_date: "2024-01-31" },
				{ start_date: "2024-02-01" },
			],
		});

		const [segment] = internal(out);
		assert.equal(internal(out).length, 1);
		assert.equal(segment?.end_date, null);
		assert.equal(segment?.months, 6);
	});

	test("重叠的同 key 段也是一段", () => {
		const out = run({
			assignments: [
				{ start_date: "2024-01-01", end_date: "2024-03-31" },
				{ start_date: "2024-02-01", end_date: "2024-02-15" },
			],
		});

		const [segment] = internal(out);
		assert.equal(internal(out).length, 1);
		assert.equal(segment?.start_date, "2024-01-01");
		assert.equal(segment?.end_date, "2024-03-31");
		assert.equal(segment?.months, 3);
	});

	test("key 不同就是两段", () => {
		const out = run({
			assignments: [
				{ start_date: "2024-01-01", end_date: "2024-01-31" },
				{ start_date: "2024-02-01", segment_key: "K2" },
			],
		});

		assert.equal(internal(out).length, 2);
	});

	test("同 key 但中间断开，仍是两段", () => {
		const out = run({
			assignments: [
				{ start_date: "2020-01-01", end_date: "2020-12-31" },
				{ start_date: "2024-01-01", end_date: "2024-06-30" },
			],
		});

		assert.deepEqual(
			internal(out).map((row) => row.months),
			[12, 6],
		);
	});

	test("中间夹了另一段别的 key，也不妨碍这一头合并", () => {
		const out = run({
			assignments: [
				{ start_date: "2024-01-01", end_date: "2024-03-31" },
				{ start_date: "2024-02-01", end_date: "2024-02-29", segment_key: "K2" },
				{ start_date: "2024-04-01", end_date: "2024-06-30" },
			],
		});

		assert.equal(internal(out).length, 2);
		assert.equal(internal(out).find((row) => row.months === 6)?.months, 6);
	});

	test("没有 segment_key 的段各自成段，并报出来", () => {
		const out = run({
			assignments: [
				{ start_date: "2024-01-01", end_date: "2024-01-31", segment_key: "" },
				{ start_date: "2024-02-01", end_date: "2024-02-29", segment_key: "" },
			],
		});

		assert.equal(internal(out).length, 2);
		assert.match(out.said, /缺少 segment_key 2 段，已保留为独立经历/);
	});

	test("同一个 key 出现在两个人身上，永远不合并", () => {
		const out = run({
			people: [{ emp_id: "E1" }, { emp_id: "E2" }],
			assignments: [
				{ emp_id: "E1", start_date: "2024-01-01", end_date: "2024-01-31" },
				{ emp_id: "E2", start_date: "2024-02-01" },
			],
		});

		assert.deepEqual(
			internal(out).map((row) => row.emp_id),
			["E1", "E2"],
		);
	});
});

describe("入职前经历", () => {
	test("开放区间截止到入职日；没有入职日的拒绝", () => {
		const out = run({
			people: [
				{ emp_id: "E1", hire_date: "2021-01-01" },
				{ emp_id: "E2", hire_date: "" },
			],
			external: [
				{ emp_id: "E1", start_date: "2020-01-01" },
				{ emp_id: "E2", start_date: "2020-01-01" },
			],
		});

		assert.deepEqual(
			external(out).map((row) => row.emp_id),
			["E1"],
		);
		assert.equal(external(out)[0]?.end_date, "2021-01-01");
		assert.match(out.said, /无入职日 1 段，已拒绝导入/);
	});

	test("结束日晚于入职日的段读不通，拒绝；恰好等于入职日是合法边界", () => {
		const out = run({
			people: [{ emp_id: "E1", hire_date: "2021-01-01" }],
			external: [
				{ start_date: "2019-01-01", end_date: "2021-06-01" },
				{ start_date: "2018-01-01", end_date: "2021-01-01" },
			],
		});

		assert.deepEqual(
			external(out).map((row) => row.end_date),
			["2021-01-01"],
		);
		assert.match(out.said, /晚于入职日 1 段，已拒绝导入/);
	});

	test("读不懂的结束日不会被入职日补上", () => {
		const out = run({
			people: [{ emp_id: "E1", hire_date: "2021-01-01" }],
			external: [{ start_date: "2020-01-01", end_date: "bad" }],
		});

		assert.equal(external(out).length, 0);
		assert.match(out.said, /日期格式无效 1 段，已拒绝导入/);
	});

	test("入职日未知时仍拒绝未来的入职前经历", () => {
		const out = run({
			people: [{ hire_date: "" }],
			external: [{ start_date: "2030-01-01", end_date: "2031-01-01" }],
		});
		assert.equal(external(out).length, 0);
		assert.match(out.said, /生效日在未来 1 段/);
	});

	test("入职前经历的结束日同样不能在未来", () => {
		const out = run({
			people: [{ hire_date: "" }],
			external: [{ start_date: "2020-01-01", end_date: "2031-01-01" }],
		});
		assert.equal(external(out).length, 0);
		assert.match(out.said, /结束日在未来 1 段/);
	});

	test("待业段显示为待业，且不带描述", () => {
		const out = run({
			external: [
				{
					start_date: "2019-01-01",
					end_date: "2019-06-30",
					description: "不该留下来的描述",
					unemployed: true,
				},
			],
		});

		assert.equal(external(out)[0]?.unemployed, true);
		assert.equal(external(out)[0]?.title, UNEMPLOYED);
		assert.equal(external(out)[0]?.description, "");
	});

	test("公司属性只留非空项，全空写 null", () => {
		const out = run({
			people: [{ emp_id: "E1" }, { emp_id: "E2" }],
			external: [
				{
					emp_id: "E1",
					start_date: "2019-01-01",
					end_date: "2019-06-30",
					company_tag: "大厂",
				},
				{ emp_id: "E2", start_date: "2019-01-01", end_date: "2019-06-30" },
			],
		});

		assert.deepEqual(external(out)[0]?.company_meta, { company_tag: "大厂" });
		assert.equal(external(out)[1]?.company_meta, null);
	});

	test("待业标记不是布尔就是适配器坏了，整轮报错退出", () => {
		assert.throws(
			() =>
				sourceData({
					employees: [{ ...PERSON }],
					assignments: [],
					external: [{ ...EXTERNAL, unemployed: "false" }],
					sequences: [],
					levels: [],
				}),
			/unemployed 不是布尔值/,
		);
	});
});

describe("员工档案", () => {
	test("当前信息来自那一段还开着的公司内经历", () => {
		const out = run({
			assignments: [
				{ start_date: "2020-01-01", end_date: "2021-12-31", title: "旧岗位" },
				{ start_date: "2022-01-01", title: "现岗位", segment_key: "K2" },
			],
		});

		assert.equal(out.employee[0]?.cur_title, "现岗位");
		assert.equal(out.employee[0]?.cur_dept, "部门");
	});

	test("已经结束的历史段不是当前", () => {
		const out = run({
			assignments: [
				{ start_date: "2020-01-01", end_date: "2021-12-31", title: "历史岗位" },
			],
		});

		assert.equal(out.employee[0]?.cur_title, "");
	});

	test("同时开着两段时当前字段留空，并报出冲突", () => {
		const out = run({
			assignments: [
				{ start_date: "2023-01-01", segment_key: "K1" },
				{ start_date: "2024-01-01", segment_key: "K2" },
			],
		});

		assert.equal(out.employee[0]?.cur_title, "");
		assert.match(out.said, /当前公司内经历冲突 1 人/);
	});

	test("一段经历都没有的人照样进库", () => {
		const out = run({ people: [{ emp_id: "E1", name: "只有档案" }] });

		assert.equal(out.employee[0]?.name, "只有档案");
		assert.equal(out.employee[0]?.cur_title, "");
	});

	test("读不懂的入职日留空并说一句，不拒绝这个人", () => {
		const out = run({ people: [{ emp_id: "E1", hire_date: "bad" }] });

		assert.equal(out.employee[0]?.hire_date, null);
		assert.match(out.said, /入职日期格式无效 1 行，入职日已留空/);
	});
});

describe("职级档与学历档", () => {
	test("当前职级按职级表归档，档高跟着档走", () => {
		const out = run({ assignments: [{ level: "P7" }] });

		assert.equal(out.employee[0]?.cur_level, "P7");
		assert.equal(out.employee[0]?.cur_level_band, "高级");
		assert.equal(out.employee[0]?.cur_level_rank, 7);
	});

	test("职级表里没有的职级不进任何一档，报出人数", () => {
		const out = run({ assignments: [{ level: "L3" }] });

		assert.equal(out.employee[0]?.cur_level, "L3");
		assert.equal(out.employee[0]?.cur_level_band, "");
		assert.equal(out.employee[0]?.cur_level_rank, null);
		assert.match(out.said, /当前职级不在职级表里 1 人（L3 1）/);
	});

	test("职级表自相矛盾是适配器坏了，整轮退出", () => {
		const bad = (levels: { level: string; band: string; rank: string }[]) =>
			assert.throws(() => run({ levels }));
		bad([
			{ level: "P6", band: "中级", rank: "6" },
			{ level: "P6", band: "高级", rank: "7" },
		]);
		bad([
			{ level: "P6", band: "中级", rank: "6" },
			{ level: "P5", band: "中级", rank: "5" },
		]);
		bad([{ level: "P6", band: "中级", rank: "六" }]);
		bad([{ level: "P6", band: "中级", rank: "" }]);
		bad([{ level: "P6", band: "", rank: "6" }]);
	});

	test("学历按五档记档高；五档之外的写法留空并报出来", () => {
		const out = run({
			people: [
				{ emp_id: "E1", education_level: "硕士" },
				{ emp_id: "E2", education_level: "硕士研究生" },
				{ emp_id: "E3", education_level: "" },
			],
		});

		assert.deepEqual(
			out.employee.map((e) => [e.education_level, e.education_rank]),
			[
				["硕士", 4],
				["", null],
				["", null],
			],
		);
		assert.match(out.said, /学历不在五档之内 1 行（硕士研究生 1）/);
	});
});

describe("人群", () => {
	test("没有工号的档案行被拒绝并报告数量", () => {
		const out = run({
			people: [{ emp_id: "E1" }, { emp_id: "" }, { emp_id: "   " }],
			assignments: [{ emp_id: "E1", start_date: "2020-01-01" }],
		});

		assert.deepEqual(
			out.employee.map((row) => row.emp_id),
			["E1"],
		);
		assert.match(out.said, /员工档案缺少工号 2 行，已拒绝导入/);
	});

	test("指向库外的经历段丢弃", () => {
		const out = run({
			people: [{ emp_id: "E1", name: "在册" }],
			assignments: [
				{ emp_id: "E1", start_date: "2020-01-01" },
				{ emp_id: "E9", start_date: "2020-01-01" },
			],
		});

		assert.deepEqual(
			out.experience.map((row) => row.emp_id),
			["E1"],
		);
		assert.match(out.said, /不属于本次人群/);
	});

	test("整行重复只是导出毛刺，去重后不算冲突", () => {
		const out = run({
			people: [
				{ emp_id: "E1", name: "重复导出" },
				{ emp_id: "E1", name: "重复导出" },
			],
			assignments: [{ emp_id: "E1", start_date: "2020-01-01" }],
		});

		assert.deepEqual(
			out.employee.map((row) => row.emp_id),
			["E1"],
		);
		assert.match(out.said, /整行重复 1 行/);
		assert.doesNotMatch(out.said, /字段冲突/);
	});

	test("同工号但字段不同，连人带经历一起拒绝", () => {
		const out = run({
			people: [
				{ emp_id: "E1", name: "一个名字" },
				{ emp_id: "E1", name: "另一个名字" },
				{ emp_id: "E2", name: "无辜路人" },
			],
			assignments: [
				{ emp_id: "E1", start_date: "2020-01-01" },
				{ emp_id: "E2", start_date: "2020-01-01" },
			],
		});

		assert.deepEqual(
			out.employee.map((row) => row.emp_id),
			["E2"],
		);
		assert.deepEqual(
			out.experience.map((row) => row.emp_id),
			["E2"],
		);
		assert.match(out.said, /字段冲突 1 人/);
		assert.match(out.said, /E1/);
	});

	for (const [field, a, b] of [
		["linked_person_id", "P-1", "P-2"],
		["major", "计算机", "数学"],
		["graduation_year", "2018", "2019"],
	] as const) {
		test(`同工号仅 ${field} 不同也按字段冲突拒收`, () => {
			const out = run({
				people: [
					{ emp_id: "E1", [field]: a } as Partial<typeof PERSON>,
					{ emp_id: "E1", [field]: b } as Partial<typeof PERSON>,
					{ emp_id: "E2" },
				],
				assignments: [
					{ emp_id: "E1", start_date: "2020-01-01" },
					{ emp_id: "E2", start_date: "2020-01-01" },
				],
			});

			assert.deepEqual(
				out.employee.map((row) => row.emp_id),
				["E2"],
			);
			assert.match(out.said, /字段冲突 1 人/);
			assert.match(out.said, /E1/);
		});
	}

	test("完全相同的外部经历行与无 segment_key 内部经历行自动去重并报告", () => {
		const dupExternal = {
			emp_id: "E1",
			start_date: "2018-01-01",
			end_date: "2019-12-31",
			company: "合成科技",
			title: "工程师",
			description: "负责后端",
		};
		const dupInternal = {
			emp_id: "E1",
			start_date: "2020-01-01",
			end_date: "2021-12-31",
			segment_key: "",
		};
		const out = run({
			assignments: [dupInternal, dupInternal],
			external: [dupExternal, dupExternal],
		});

		assert.equal(internal(out).length, 1);
		assert.equal(external(out).length, 1);
		assert.match(out.said, /经历整行重复 2 段，已去重/);
	});
});

describe("记录", () => {
	test("档位表合并职级档、学历五档和评级流的档", () => {
		const out = run({});
		assert.deepEqual(
			out.scale.filter((row) => row.stream === "level"),
			[
				{ stream: "level", value: "中级", rank: 6 },
				{ stream: "level", value: "高级", rank: 7 },
			],
		);
		assert.equal(
			out.scale.filter((row) => row.stream === "education").length,
			5,
		);
		assert.deepEqual(
			out.scale.filter((row) => row.stream === "perf").map((row) => row.value),
			["B", "A"],
		);
	});

	test("同一期的修订按登记时刻留最终一条，分不出的整组拒绝", () => {
		const out = run({
			people: [{}, { emp_id: "E2" }],
			records: [
				{ value: "A", recorded_at: "2023-07-10" },
				{ value: "B", recorded_at: "2023-07-20" },
				{ emp_id: "E2", value: "A", recorded_at: "2023-07-10" },
				{ emp_id: "E2", value: "B", recorded_at: "2023-07-10" },
				{ period_start: "2023-07-01", period_end: "2023-12-31", value: "A" },
				{ period_start: "2023-07-01", period_end: "2023-12-31", value: "A" },
			],
		});
		assert.deepEqual(
			out.records.map((r) => [r.emp_id, r.period_start, r.value]),
			[
				["E1", "2023-01-01", "B"],
				["E1", "2023-07-01", "A"],
			],
		);
		assert.match(out.said, /多条修订 2 组.*其中 1 组分不出最终一条/);
	});

	test("拒绝并报告读不懂、倒置、未来、缺结束日和档外的记录", () => {
		const out = run({
			records: [
				{ stream: "salary" },
				{ period_start: "2023-13-01" },
				{ period_start: "2023-06-30", period_end: "2023-01-01" },
				{ period_start: "2024-07-01", period_end: "2024-12-31" },
				{ period_end: "" },
				{ value: "S" },
				{ stream: "hipo", period_end: "", value: "入池" },
			],
		});
		assert.deepEqual(
			out.records.map((r) => [r.stream, r.period_end]),
			[["hipo", null]],
		);
		for (const why of [
			/不属于声明过的流 1 条/,
			/日期格式无效 1 条/,
			/日期倒置 1 条/,
			/开始日在未来 1 条/,
			/缺少这一期的结束日 1 条/,
			/档不在档位表里 1 条/,
		])
			assert.match(out.said, why);
	});

	test("流名不能占用职级档和学历档", () => {
		assert.throws(
			() =>
				run({
					streams: [
						{
							stream: "level",
							kind: "rating",
							label: "x",
							period: "",
							notes: "",
						},
					],
				}),
			/留给职级档与学历档/,
		);
	});
});

describe("公司知识", () => {
	const INDUSTRIES = [
		{ name: "消费/零售", parent: "" },
		{ name: "外卖", parent: "消费/零售" },
		{ name: "物流", parent: "" },
		{ name: "即时配送", parent: "物流" },
	];
	const KNOWLEDGE = {
		industries: INDUSTRIES,
		companies: [
			{ name: "乙未网络", group_name: "乙未集团" },
			{ name: "没人待过的公司", group_name: "" },
		],
		companyIndustries: [
			{ company: "乙未网络", industry: "外卖", main: true },
			{ company: "乙未网络", industry: "即时配送", main: null },
		],
		companyCircles: [{ company: "乙未网络", circle: "某组合" }],
		companyAliases: [{ raw_name: "乙未", company: "乙未网络" }],
	};
	const worked = (company: string, emp_id = "E1") => ({
		emp_id,
		company,
		start_date: "2018-01-01",
		end_date: "2019-01-01",
	});

	const YIWEI = {
		name: "乙未网络",
		group_name: "乙未集团",
		industries: ["即时配送", "外卖", "消费/零售", "物流"],
		main_industries: ["外卖", "消费/零售"],
		circles: ["某组合"],
	};
	const NOBODY = {
		name: "没人待过的公司",
		group_name: "没人待过的公司",
		industries: [],
		main_industries: [],
		circles: [],
	};

	test("行业连同上级展开，主营和涉足分开；没人待过的公司照样保留", () => {
		const out = run({ ...KNOWLEDGE, external: [worked("乙未网络")] });
		assert.deepEqual(out.companies, [YIWEI, NOBODY]);
		assert.deepEqual(out.industries.length, INDUSTRIES.length);
		assert.deepEqual(
			out.industries.find((i) => i.name === "外卖"),
			{ name: "外卖", parent: "消费/零售" },
		);
	});

	test("没有任何入职前经历时，声明的公司、别名与规范名本身一条不少", () => {
		const out = run({ ...KNOWLEDGE, external: [] });
		assert.deepEqual(out.companies, [YIWEI, NOBODY]);
		assert.deepEqual(out.companyAliases, [
			{ raw_name: "乙未", company: "乙未网络" },
			{ raw_name: "乙未网络", company: "乙未网络" },
			{ raw_name: "没人待过的公司", company: "没人待过的公司" },
		]);
		assert.match(out.said, /公司 2 家，认得的写法 3 种/);
		assert.doesNotMatch(out.said, /对上了公司|没对上/);
		assert.equal(out.resolveCompany(" 乙未 "), "乙未网络");
		assert.equal(out.resolveCompany("没人待过的公司"), "没人待过的公司");
		assert.equal(out.resolveCompany("没声明的公司"), undefined);
	});

	test("经历上的写法先按别名、再按规范名对，不分大小写和首尾空白；经历上的公司名不改", () => {
		const out = run({
			...KNOWLEDGE,
			companies: [...KNOWLEDGE.companies, { name: "Acme", group_name: "" }],
			external: [worked("乙未"), worked("acme")],
		});
		assert.deepEqual(out.companyAliases, [
			{ raw_name: "acme", company: "Acme" },
			{ raw_name: "Acme", company: "Acme" },
			{ raw_name: "乙未", company: "乙未网络" },
			{ raw_name: "乙未网络", company: "乙未网络" },
			{ raw_name: "没人待过的公司", company: "没人待过的公司" },
		]);
		assert.deepEqual(
			external(out)
				.map((row) => row.company)
				.sort(),
			["acme", "乙未"],
		);
		assert.equal(
			out.companies.find((c) => c.name === "Acme")?.group_name,
			"Acme",
		);
	});

	test("规范名只差大小写的两家公司各认自己的写法，其余写法有歧义不算", () => {
		const out = run({
			...KNOWLEDGE,
			companies: [
				{ name: "Acme", group_name: "" },
				{ name: "ACME", group_name: "" },
			],
			companyIndustries: [],
			companyCircles: [],
			companyAliases: [],
			external: [worked("Acme"), worked("acme")],
		});
		assert.deepEqual(out.companyAliases, [
			{ raw_name: "Acme", company: "Acme" },
			{ raw_name: "ACME", company: "ACME" },
		]);
		assert.match(out.said, /没对上 1 种，人多的：acme 1 人/);
	});

	test("对不上的写法按人数报出来；待业不算公司", () => {
		const people = ["E1", "E2", "E3"].map((emp_id) => ({ emp_id }));
		const out = run({
			...KNOWLEDGE,
			people,
			external: [
				worked("乙未网络"),
				worked("甲公司", "E1"),
				worked("甲公司", "E2"),
				worked("丙公司", "E3"),
				{ ...worked("", "E3"), start_date: "2019-02-01", unemployed: true },
			],
		});
		assert.match(out.said, /入职前 4 段里 1 段对上了公司，1 段有行业/);
		assert.match(out.said, /没对上 2 种，人多的：甲公司 2 人、丙公司 1 人/);
	});

	test("一种写法按别名对到两家公司，哪家都不算", () => {
		const out = run({
			...KNOWLEDGE,
			companies: [...KNOWLEDGE.companies, { name: "乙未物流", group_name: "" }],
			companyAliases: [
				{ raw_name: "乙未", company: "乙未网络" },
				{ raw_name: "乙未", company: "乙未物流" },
			],
			external: [worked("乙未")],
		});
		assert.deepEqual(
			out.companyAliases.map((row) => row.raw_name),
			["乙未物流", "乙未网络", "没人待过的公司"],
		);
		assert.match(out.said, /别名对到不止一家公司 1 种写法/);
	});

	test("引用了没声明的公司或行业、行业树成环，是数据源坏了，整轮退出", () => {
		assert.throws(
			() =>
				run({
					...KNOWLEDGE,
					companyIndustries: [
						{ company: "乙未网络", industry: "没这个行业", main: true },
					],
				}),
			/没这个行业 不在 industries 里/,
		);
		assert.throws(
			() =>
				run({
					...KNOWLEDGE,
					companyAliases: [{ raw_name: "某写法", company: "没这家公司" }],
				}),
			/没这家公司 不在 companies 里/,
		);
		assert.throws(
			() =>
				run({
					industries: [
						{ name: "甲", parent: "乙" },
						{ name: "乙", parent: "甲" },
					],
				}),
			/成环/,
		);
	});

	test("数据源没有公司知识时照样同步，什么都不报", () => {
		const out = run({ external: [worked("乙未网络")] });
		assert.deepEqual(out.companies, []);
		assert.doesNotMatch(out.said, /公司写法|对上了公司/);
	});
});

describe("契约", () => {
	for (const [table, row] of [
		["employees", PERSON],
		["assignments", ASSIGNMENT],
		["external", EXTERNAL],
		["levels", LEVELS[0]],
	] as const) {
		test(`${table}逐行核验契约列，显式空值不等于缺列`, () => {
			assert.ok(row);
			const empty = Object.fromEntries(
				Object.keys(row).map((key) => [key, ""]),
			);
			const raw = {
				employees: [],
				assignments: [],
				external: [],
				sequences: [],
				levels: [],
				[table]: [row, empty],
			};
			assert.equal(sourceData(raw)[table].length, 2);
			delete empty.emp_id;
			delete empty.level;
			assert.throws(
				() => sourceData(raw),
				new RegExp(`${table} 第 2 行.*缺少契约列`),
			);
		});
	}

	test("缺一列就按名字报出来", () => {
		assert.throws(
			() =>
				sourceData({
					employees: [{ emp_id: "E1" }],
					assignments: [],
					external: [],
					sequences: [],
					levels: [],
				}),
			/hire_date/,
		);
	});
});
