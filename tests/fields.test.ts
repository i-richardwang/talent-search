import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { dimCompare, FILTER_LIST_MAX } from "#/kernel/dimensions";
import {
	experienceCondition,
	personCondition,
	termOf,
	VALUES_MAX,
} from "#/kernel/search/fields";
import { contentKey, draftsOf } from "#/kernel/search/query";
import { appended, sanitizeSpec } from "#/kernel/search/spec";
import { MAX_TERM_LEN } from "#/kernel/term";
import { boundedText, TEXT_MAX } from "#/kernel/text";
import { atLeast, claim, experience, person } from "./conditions";

describe("经历词的边界", () => {
	test("字面原样保留，只去掉两头的空白", () => {
		assert.equal(termOf("  安全运营 "), "安全运营");
		assert.equal(termOf("做过安全运营的人"), "做过安全运营的人");
		assert.equal(termOf("machine learning"), "machine learning");
		assert.equal(termOf("C++"), "C++");
	});

	test("单字和超长正文都不是经历词", () => {
		assert.equal(termOf("算"), undefined);
		assert.equal(termOf("算法".repeat(MAX_TERM_LEN)), undefined);
		assert.equal(
			termOf("算法".repeat(MAX_TERM_LEN / 2)),
			"算法".repeat(MAX_TERM_LEN / 2),
		);
		assert.equal(termOf(""), undefined);
		assert.equal(termOf(123), undefined);
	});

	test("短文本的边界和经历词的边界是两条：前者只限长度", () => {
		assert.equal(
			boundedText(`  ${"词".repeat(TEXT_MAX + 10)}  `)?.length,
			TEXT_MAX,
		);
		assert.equal(boundedText("   "), undefined);
	});
});

describe("按栏位拼条件", () => {
	test("一段经历上的各项合成一条：词用来召回，公司与来源限定这一段，时长单独累计", () => {
		const c = claim(["增长", "用户增长"], {
			company: ["字节"],
			companyTag: ["大厂", "未知"],
			kind: "external",
			minMonths: 36,
		});
		assert.deepEqual(c.seek.patterns, ["增长", "用户增长"]);
		assert.deepEqual(c.predicate, {
			kind: "and",
			items: [
				{ kind: "compare", col: "kind", op: "=", value: "external" },
				{
					kind: "like",
					col: "company",
					pattern: "%字节%",
					caseInsensitive: true,
				},
				{ kind: "compare", col: "company_tag", op: "=", value: "大厂" },
			],
		});
		assert.equal(c.minMonths, 36);
		assert.equal(
			c.label,
			"外部经历 · 大厂 · 字节 · 增长 或 用户增长 · 3 年以上",
		);
	});

	test("英文和数字两头加边界，符号按字面", () => {
		assert.deepEqual(claim(["Java", "C++"]).seek.patterns, [
			"(?<![a-z0-9])Java(?![a-z0-9])",
			"(?<![a-z0-9])C\\+\\+",
		]);
	});

	test("排除按单段时长判断，不跨段累计", () => {
		const c = experience({ what: ["实习"], mode: "exclude", minMonths: 6 });
		assert.equal(c.minMonths, undefined);
		assert.deepEqual(c.predicate, {
			kind: "compare",
			col: "months",
			op: ">=",
			value: 6,
		});
	});

	test("一段经历满足不了的、什么都没填的，不成条件", () => {
		const department = ["推荐平台部"];
		for (const fields of [
			{ department, company: ["字节"] },
			{ department, companyTag: ["大厂"] },
			{ department, kind: "external" as const },
			{ company: ["字节"], kind: "internal" as const },
			{ what: ["的"] },
			{ company: ["   "] },
			{},
		])
			assert.equal(experienceCondition(fields), null, JSON.stringify(fields));
		assert.equal(personCondition({ field: "school", values: [] }), null);
	});

	test("人的条件没有排除：「不要校招的」该说成「社招」", () => {
		assert.equal(
			personCondition({
				field: "recruitment",
				values: ["校招"],
				mode: "exclude",
			}),
			null,
		);
	});

	test("经历词有上限；栏位取值只受筛选列表的上限", () => {
		const what = ["甲乙", "丙丁", "戊己", "庚辛", "壬癸", "子丑", "寅卯"];
		assert.equal(claim(what).seek.patterns.length, VALUES_MAX);
		const tags = Array.from(
			{ length: FILTER_LIST_MAX + 6 },
			(_, i) => `档${i}`,
		);
		const { predicate } = experience({ companyTag: tags });
		assert.equal(
			predicate.kind === "in" ? predicate.values.length : 0,
			FILTER_LIST_MAX,
		);
	});

	test("名字照实说全，超过三个说前三个和总数", () => {
		assert.equal(person("level", ["P6", "P7"]).label, "当前职级 · P6 或 P7");
		assert.equal(
			experience({ company: ["甲", "乙", "丙", "丁"] }).label,
			"甲 或 乙 或 丙 等 4 个",
		);
	});
});

describe("身份", () => {
	const boost = claim(["带团队", "团队管理"], { mode: "boost" });

	test("同样的内容得到同一个编号；停用与否是同一条，强度变了是另一条", () => {
		assert.equal(boost.id, claim(["带团队", "团队管理"], { mode: "boost" }).id);
		assert.equal(contentKey(boost), contentKey({ ...boost, off: "user" }));
		assert.notEqual(contentKey(boost), contentKey({ ...boost, mode: "must" }));
	});

	test("往已有条件后面加：重复的不再加，停用着的同一条改为启用", () => {
		const algo = claim("算法");
		assert.deepEqual(
			appended([{ ...algo, off: "user" }, boost], [algo, claim("产品")]),
			[algo, boost, claim("产品")],
		);
	});
});

describe("不可信输入", () => {
	test("拼好的条件过一遍校验，一个字段都不变", () => {
		const spec = {
			conditions: [
				claim(["大模型", "LLM"]),
				claim("带团队", { mode: "boost", off: "user" }),
				experience({ what: ["实习"], mode: "exclude" }),
				claim("增长", { kind: "external", minMonths: 36 }),
				person("school", "清华"),
				atLeast("education", "本科"),
			],
		};
		assert.deepEqual(sanitizeSpec(JSON.parse(JSON.stringify(spec))), spec);
	});

	test("判断树不合形状的整条丢掉，任何形状的输入都不抛错", () => {
		const { predicate: _predicate, ...head } = claim("算法");
		for (const predicate of [
			undefined,
			"true",
			{ kind: "raw", sql: "pg_sleep(1)" },
			{ kind: "compare", col: "months", op: ">=", value: 1, sql: "x" },
		])
			assert.deepEqual(draftsOf([{ ...head, predicate }]), []);
		for (const raw of [null, undefined, 0, "", {}, "一句话", [42], [[]]])
			assert.deepEqual(draftsOf(raw), [], JSON.stringify(raw));
	});
});

describe("有高低的维：某档及以上", () => {
	test("只有职级和学历能说及以上", () => {
		assert.equal(atLeast("education", "本科").label, "学历 · 本科及以上");
		assert.equal(
			personCondition({ field: "recruitment", atLeast: "社招" }),
			null,
		);
	});

	test("候选按档高排，不按名字：P10 在 P9 后面", () => {
		const rows = [
			{ value: "P10", n: 1, rank: 10 },
			{ value: "P9", n: 5, rank: 9 },
		];
		assert.deepEqual(
			rows.sort((a, b) => dimCompare("level", a, b)).map((r) => r.value),
			["P9", "P10"],
		);
	});
});
