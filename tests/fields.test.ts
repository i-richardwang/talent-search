import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { dimCompare, FILTER_LIST_MAX } from "#/kernel/dimensions";
import {
	experienceCondition,
	personCondition,
	termOf,
	VALUES_MAX,
} from "#/kernel/search/fields";
import {
	allOf,
	anyOf,
	type Predicate,
	usesHit,
} from "#/kernel/search/predicate";
import { explainCondition } from "#/kernel/search/predicate-explain";
import {
	allowedModes,
	CONDITION_MAX,
	contentKey,
	draftsOf,
	effectivePredicate,
	identityKey,
	legacyCondition,
	MODES,
	type QueryCondition,
	readDraft,
	whatKey,
	withIds,
	withMode,
	withOff,
	withStrongRoutes,
} from "#/kernel/search/query";
import {
	appended,
	changesOf,
	sameConditions,
	sanitizeSpec,
} from "#/kernel/search/spec";
import { MAX_TERM_LEN } from "#/kernel/term";
import { boundedText, TEXT_MAX } from "#/kernel/text";
import { atLeast, claim, experience, person } from "./conditions";

const STRONG: Predicate = {
	kind: "in",
	col: "route",
	hit: true,
	values: ["role", "title", "skill"],
};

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

	test("行业限定外部公司的主营行业，几个里符合一个就行", () => {
		const c = experience({ industry: ["外卖", "电商"] });
		assert.deepEqual(c.predicate, {
			kind: "array",
			col: "main_industries",
			op: "overlap",
			values: ["外卖", "电商"],
		});
		assert.equal(c.label, "行业 · 外卖 或 电商");
		assert.equal(c.seek, undefined, "只看公司登记的行业，不去经历文字里找");
		assert.equal(
			experience({ industry: ["外卖"], what: ["运营"] }).label,
			"行业 · 外卖 · 运营",
		);
	});

	test("一段经历满足不了的、什么都没填的，不成条件", () => {
		const department = ["推荐平台部"];
		for (const fields of [
			{ department, company: ["字节"] },
			{ department, companyTag: ["大厂"] },
			{ department, industry: ["外卖"] },
			{ industry: ["外卖"], kind: "internal" as const },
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

	test("说的是什么不含怎么用：换强度、停用、改名都还是那一条；换了词、判断或判据就不是", () => {
		const algo = claim("算法");
		for (const used of [
			withMode(algo, "exclude"),
			withOff(algo, "user"),
			{ ...algo, label: "做过算法" },
		]) {
			assert.equal(whatKey(used), whatKey(algo));
			assert.equal(identityKey(used), identityKey(algo));
		}
		for (const other of [
			claim("推荐"),
			claim("算法", { company: ["甲辰"] }),
			claim("算法", { criterion: "本人做算法研发" }),
			claim("算法", { minMonths: 12 }),
		])
			assert.notEqual(whatKey(other), whatKey(algo));
		assert.notEqual(identityKey({ ...algo, id: "other" }), identityKey(algo));
	});

	test("只换了强度或收窄范围也是一次调整，历史里要看得见且不把同一条报成又加又删", () => {
		const algo = claim("算法");
		const excluded = withMode(algo, "exclude");
		assert.deepEqual(changesOf([algo, boost], [excluded, boost]), {
			added: [],
			updated: [excluded],
			removed: [],
		});
		const narrowed = withStrongRoutes(algo);
		assert.deepEqual(changesOf([algo, boost], [narrowed, boost]), {
			added: [],
			updated: [narrowed],
			removed: [],
		});
		assert.equal(sameConditions([algo], [excluded]), false);
		assert.equal(sameConditions([algo], [narrowed]), false);
		assert.equal(sameConditions([algo], [{ ...algo }]), true);
	});

	test("界面给的几档强度，正好是交上来能收下的那几档", () => {
		for (const c of [
			claim("算法"),
			claim("算法", { minMonths: 12 }),
			experience({ company: ["甲辰"] }),
			person("level", ["P7"]),
		])
			assert.deepEqual(
				MODES.filter((mode) => readDraft(withMode(c, mode)).ok),
				allowedModes(c),
				c.label,
			);
	});

	test("往已有条件后面加：重复的不再加，停用着的同一条改为启用", () => {
		const algo = claim("算法");
		assert.deepEqual(
			appended([{ ...algo, off: "user" }, boost], [algo, claim("产品")]),
			[algo, boost, claim("产品")],
		);
	});
});

describe("按词排除默认只看哪几处", () => {
	const excluding = (c: QueryCondition) => withMode(c, "exclude");
	const titled: Predicate = {
		kind: "compare",
		col: "route",
		hit: true,
		op: "=",
		value: "title",
	};

	test("命中就排除的，执行时只认任职记录、岗位与技能；存着的条件里不多写一个字", () => {
		for (const fields of [
			{},
			{ company: ["甲辰"] },
			{ company: ["甲辰"], kind: "external" as const },
		]) {
			const c = experience({ mode: "exclude", what: ["外包"], ...fields });
			assert.deepEqual(effectivePredicate(c), allOf([c.predicate, STRONG]));
			assert.equal(usesHit(c.predicate, "route"), false);
		}
	});

	test("自己写明了看哪几处的照写的来，写在里层也算", () => {
		for (const predicate of [
			titled,
			anyOf([
				titled,
				{ kind: "compare", col: "kind", op: "=", value: "external" },
			]),
		])
			assert.deepEqual(
				effectivePredicate(excluding({ ...claim("外包"), predicate })),
				predicate,
			);
	});

	test("必须与加分、要读经历才定的排除、没有词的排除都不加", () => {
		for (const c of [
			claim("外包"),
			claim("外包", { mode: "boost" }),
			excluding(claim("外包", { criterion: "只做过外包" })),
			excluding({
				...claim("外包"),
				seek: { patterns: [], criterion: "外包" },
			}),
			experience({ mode: "exclude", company: ["甲辰"] }),
		])
			assert.deepEqual(effectivePredicate(c), c.predicate);
	});

	test("条件详情说的就是实际执行的", () => {
		const said = (c: QueryCondition) =>
			JSON.stringify(explainCondition(c, new Map()).options);
		assert.match(said(excluding(claim("外包"))), /任职记录.*岗位.*技能/);
		assert.equal(said(claim("外包")), "[]");
	});

	test("换强度只换强度，来回换原样还原", () => {
		for (const c of [
			claim("外包"),
			claim("外包", { company: ["甲辰"] }),
			{ ...claim("外包"), predicate: titled },
			experience({ company: ["甲辰"] }),
		]) {
			assert.deepEqual(excluding(c), { ...c, mode: "exclude" });
			assert.deepEqual(withMode(excluding(c), "must"), c);
		}
		assert.equal(
			withMode(claim("推荐", { minMonths: 36 }), "boost").minMonths,
			36,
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

	test("有一条不合规就整份拒收，说得出是哪一条；不会少一条照跑", () => {
		const good = claim("推荐");
		const { predicate: _predicate, ...head } = claim("算法");
		const bad = [
			{ ...head },
			{ ...head, predicate: "true" },
			{ ...head, predicate: { kind: "raw", sql: "pg_sleep(1)" } },
			{
				...head,
				predicate: {
					kind: "compare",
					col: "months",
					op: ">=",
					value: 1,
					sql: "",
				},
			},
			{ ...claim("算法"), mode: "maybe" },
			{ ...claim("算法"), from: "team" },
			{ ...claim("算法"), off: "gone" },
			{ ...claim("算法"), seek: { patterns: ["算法", ""] } },
			{ ...claim("算法"), seek: { patterns: ["算".repeat(121)] } },
			{ ...claim("算法"), minMonths: 0 },
			{ ...claim("算法"), where: "true" },
		];
		for (const one of bad)
			assert.throws(
				() => draftsOf([good, one]),
				{ name: "DomainError", message: /「算法」无效/ },
				JSON.stringify(one),
			);
		for (const one of [42, null, [], "一句话", { ...good, label: " " }])
			assert.throws(
				() => draftsOf([good, one]),
				{ name: "DomainError", message: /第 2 条搜索条件无效/ },
				JSON.stringify(one),
			);
		for (const raw of [null, undefined, 0, "", {}, "一句话"])
			assert.throws(() => draftsOf(raw), /查询格式无效/, JSON.stringify(raw));
		assert.deepEqual(draftsOf([]), []);
	});

	test("条数超过上限直接拒收，不截断", () => {
		const many = Array.from({ length: CONDITION_MAX + 1 }, (_, i) =>
			claim(`词${i}号`),
		);
		assert.equal(draftsOf(many.slice(1)).length, CONDITION_MAX);
		assert.throws(() => draftsOf(many), /最多 12 条条件，现在有 13 条/);
		assert.equal(
			appended(many.slice(1), many.slice(0, 1)).length,
			CONDITION_MAX + 1,
			"加条件时也不悄悄少加，由提交那一步拒收",
		);
	});
});

describe("换不成的旧条件", () => {
	const [old] = withIds([
		legacyCondition({
			id: "old",
			label: "校名很长",
			mode: "boost",
			from: "person",
		}),
	]);
	assert.ok(old);

	test("名称、强度、来源和编号照旧，内容不留；过一遍校验一个字段都不变", () => {
		assert.deepEqual(old, {
			id: "old",
			label: "校名很长",
			mode: "boost",
			off: "legacy",
			from: "person",
			predicate: { kind: "true" },
		});
		assert.deepEqual(sanitizeSpec({ conditions: [old] }), {
			conditions: [old],
		});
	});

	test("启用不了：改开关、再加一遍都还是停用；去掉「停用」或带上内容就不合规", () => {
		assert.equal(withOff(old, null), old);
		assert.equal(withOff(old, "user"), old);
		assert.deepEqual(appended([old], [old]), [old]);
		for (const more of [
			{ minMonths: 12, from: "experience" },
			{ seek: { patterns: ["算法"] }, from: "experience" },
			{ predicate: { kind: "compare", col: "school", op: "=", value: "甲校" } },
		])
			assert.throws(() => draftsOf([{ ...old, ...more }]), /「校名很长」无效/);
	});

	test("和内容恰好是「不限」的正常条件不是同一条", () => {
		const { off: _off, ...open } = old;
		assert.notEqual(contentKey(old), contentKey(open));
		assert.deepEqual(appended([old], [{ ...open, id: "new" }]).length, 2);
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
