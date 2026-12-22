import assert from "node:assert/strict";
import { after, describe, test } from "node:test";
import { explainCondition } from "#/kernel/search/predicate-explain";
import type { QueryCondition, WhereText } from "#/kernel/search/query";
import { EXPLAIN_SAMPLES } from "../scripts/design-system/preview/samples/explain";
import { setup } from "./fixture";

const teardown = await setup();
after(teardown);
const { written } = await import("./written");

const STREAMS = new Map([
	["perf", "绩效"],
	["level", "职级"],
]);

const experience = (
	where: string,
	params: WhereText["params"] = {},
	from: QueryCondition["from"] = "experience",
) => written({ from, id: "c", label: "条件", mode: "must", params, where });

describe("设计系统的样例", () => {
	for (const sample of EXPLAIN_SAMPLES)
		test(sample.title, () => {
			assert.deepEqual(
				explainCondition(sample.condition, STREAMS),
				sample.explained,
			);
		});
});

test("按期记录的几种问法都说得清", () => {
	const rows = (where: string) =>
		JSON.stringify(
			explainCondition(experience(where, {}, "person"), STREAMS).options,
		);
	const inARow = rows(
		"exists (select 1 from rating a join rating b on b.person_id = a.person_id and b.stream = a.stream and b.period_start = a.period_end + 1 where a.person_id = p.person_id and a.stream = 'perf' and a.value = 'A' and b.value = 'A')",
	);
	assert.match(inARow, /绩效/);
	assert.match(inARow, /期始/);
	const latest = rows(
		"exists (select 1 from rating r where r.person_id = p.person_id and r.stream = 'perf' and r.value = 'A' and not exists (select 1 from rating l where l.person_id = p.person_id and l.stream = r.stream and l.period_end > r.period_end))",
	);
	assert.match(latest, /没有/);
	assert.match(latest, /期末/);
});

describe("展开", () => {
	test("且里套或：来源成为每一种的抬头，或拆成几种", () => {
		const { options } = explainCondition(
			experience(
				"e.kind = 'internal' and (e.seq_l1 = '运营' or e.title ilike :t)",
				{ t: "%运营%" },
			),
			STREAMS,
		);
		assert.deepEqual(options, [
			{
				lead: "公司内经历",
				rows: [{ field: "序列", kind: "fact", value: [{ tag: "运营" }] }],
			},
			{
				lead: "公司内经历",
				rows: [
					{
						field: "岗位",
						kind: "fact",
						value: [{ word: "含" }, { tag: "运营" }],
					},
				],
			},
		]);
	});

	test("实习排除保留空岗位，说明包括经历类型与岗位", () => {
		const { options } = explainCondition(
			experience(
				"e.experience_type <> 'internship' and coalesce(e.title, '') not ilike :t",
				{ t: "%实习%" },
			),
			STREAMS,
		);
		assert.deepEqual(options, [
			{
				lead: null,
				rows: [
					{
						field: "经历类型",
						kind: "fact",
						value: [{ word: "不是" }, { tag: "实习" }],
					},
					{
						field: "岗位",
						kind: "fact",
						value: [
							{ word: "不含" },
							{ tag: "实习" },
							{ word: "（含未填写）" },
						],
					},
				],
			},
		]);
	});

	test("否定判断都说明没填的算不算；一定有值的列不说", () => {
		const said = (where: string, from: QueryCondition["from"] = "experience") =>
			JSON.stringify(
				explainCondition(experience(where, {}, from), STREAMS).options,
			);
		const level = (op: string) =>
			`p.level_rank ${op} (select s.rank from scale s where s.stream = 'level' and s.value = 'P6')`;
		for (const [where, from] of [
			["e.company <> '甲'"],
			["e.company not in ('甲', '乙')"],
			["e.title not like '%甲%'"],
			["e.title !~ '甲'"],
			["not ('甲' = any(e.industries))"],
			[level("<>"), "person"],
		] as const) {
			assert.match(said(where, from), /（须已填写）/, where);
			const col = /[ep]\.[a-z_]+/.exec(where)?.[0];
			assert.match(
				said(`${col} is null or ${where}`, from),
				/（含未填写）/,
				where,
			);
		}
		for (const where of [
			"e.kind <> 'internal'",
			"e.experience_type not in ('internship', 'project')",
			"e.months <> 6",
			"not ('甲' = any(e.skills))",
			"e.company = '甲'",
		])
			assert.doesNotMatch(said(where), /填写/, where);
	});

	test("「没填，或者不含」反过来直接说成「含」", () => {
		const { options } = explainCondition(
			experience("coalesce(e.title, '') ilike '%增长%'"),
			STREAMS,
		);
		assert.deepEqual(options, [
			{
				lead: null,
				rows: [
					{
						field: "岗位",
						kind: "fact",
						value: [{ word: "含" }, { tag: "增长" }],
					},
				],
			},
		]);
	});

	test("整组反过来说时，缺资料判断不了的要说明不算", () => {
		const head = (where: string) =>
			JSON.stringify(
				explainCondition(experience(where), STREAMS).options[0]?.rows,
			);
		assert.match(
			head("not (e.kind = 'internal' and e.department = '甲部')"),
			/并非下面这样（缺资料判断不了的不算）/,
		);
		assert.match(
			head("not (e.kind = 'internal' and e.months < 6)"),
			/并非下面这样"/,
		);
	});

	test("否定的比较不并成一行", () => {
		const { options } = explainCondition(
			experience("e.title not ilike '%实习%' or e.title not ilike '%外包%'"),
			STREAMS,
		);
		assert.equal(options.length, 2);
	});

	test("人的档比档高：职级 P7 及以上", () => {
		const { options } = explainCondition(
			experience(
				"p.level_rank >= (select s.rank from scale s where s.stream = 'level' and s.value = :band)",
				{ band: "P7" },
				"person",
			),
			STREAMS,
		);
		assert.deepEqual(options, [
			{
				lead: null,
				rows: [
					{
						field: "职级",
						kind: "fact",
						value: [{ tag: "P7" }, { word: "及以上" }],
					},
				],
			},
		]);
	});
});

test("人才联系条件显示状态、相对日期和回访日", () => {
	for (const [where, field, value] of [
		["p.touch_intent='积极看机会'", "求职意向", "积极看机会"],
		[
			"p.last_touched_at < current_date - interval '6 months'",
			"最近联系",
			"6 个月前",
		],
		[
			"p.last_touched_at >= current_date - interval '30 days'",
			"最近联系",
			"30 天前",
		],
		["p.next_follow_up_at <= current_date", "下次跟进", "今天"],
	] as const) {
		const result = explainCondition(experience(where, {}, "person"), STREAMS);
		const row = result.options[0]?.rows[0];
		assert.ok(row?.kind === "fact");
		assert.equal(row.field, field);
		assert.ok(row.value.some((p) => ("tag" in p ? p.tag : p.word) === value));
	}
});
