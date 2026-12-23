import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { parseQuery } from "#/capabilities/search/query-syntax";
import type { Mode } from "#/kernel/search/query";
import { atLeast, claim, experience, person } from "./conditions";

const exp = (mode: Mode, ...what: string[]) => experience({ mode, what });
const off = (mode: Mode, ...what: string[]) =>
	experience({ mode, off: "user", what });

describe("一行查询语法", () => {
	test("没有记号就是「必须」的经历词", () => {
		assert.deepEqual(parseQuery("线下渠道运营,带团队"), [
			exp("must", "线下渠道运营"),
			exp("must", "带团队"),
		]);
	});

	test("半角逗号分条件，`+` `-` 定强度，`/` 并列取值", () => {
		assert.deepEqual(parseQuery("大模型/推荐系统,+带团队,-实习"), [
			exp("must", "大模型", "推荐系统"),
			exp("boost", "带团队"),
			exp("exclude", "实习"),
		]);
	});

	test("带 `键:` 的项并进同一条主张：它们说的是同一段经历", () => {
		assert.deepEqual(
			parseQuery("增长/用户增长 kind:external companyTag:大厂 minMonths:36"),
			[
				claim(["增长", "用户增长"], {
					companyTag: ["大厂"],
					kind: "external",
					minMonths: 36,
				}),
			],
		);
		assert.deepEqual(parseQuery("+company:字节/腾讯,department:推荐平台部"), [
			experience({ company: ["字节", "腾讯"], mode: "boost" }),
			experience({ department: ["推荐平台部"] }),
		]);
		assert.deepEqual(
			parseQuery("industry:消费\\/零售,industry:消费\\/零售/外卖"),
			[
				experience({ industry: ["消费/零售"] }),
				experience({ industry: ["消费/零售", "外卖"] }),
			],
		);
	});

	test("人的条件自成一条，写 >= 就是及以上；认不出的键就是经历词里的字", () => {
		assert.deepEqual(
			parseQuery("+level:D7/D8,school:清华,education:>=本科,+level:>=P7,x:y"),
			[
				person("level", ["D7", "D8"], "boost"),
				person("school", "清华"),
				atLeast("education", "本科"),
				atLeast("level", "P7", "boost"),
				exp("must", "x:y"),
			],
		);
	});

	test("条件开头的 `~` 是停用，叠在强度符号前面", () => {
		assert.deepEqual(parseQuery("~渠道运营,~+带团队/带项目,~-实习"), [
			off("must", "渠道运营"),
			off("boost", "带团队", "带项目"),
			off("exclude", "实习"),
		]);
	});

	test("逗号、斜杠、键之外的字都是取值的一部分：没有第二套切词", () => {
		assert.deepEqual(parseQuery("+算法、产品"), [exp("boost", "算法、产品")]);
		assert.deepEqual(parseQuery("大模型或推荐系统"), [
			exp("must", "大模型或推荐系统"),
		]);
		assert.deepEqual(parseQuery("C++/Java"), [exp("must", "C++", "Java")]);
		assert.deepEqual(parseQuery("machine learning kind:external"), [
			claim("machine learning", { kind: "external" }),
		]);
	});

	test("空组、只有记号的组都跳过；两头的空白不算字", () => {
		assert.deepEqual(parseQuery(" 算法 ,,+, ,-,~,~+, machine learning "), [
			exp("must", "算法"),
			exp("must", "machine learning"),
		]);
		assert.deepEqual(parseQuery(""), []);
	});

	test("写了字却不成条件的、超过条数上限的都报错，不悄悄去掉", () => {
		for (const [text, group] of [
			["算法,字", "字"],
			["算法,-level:P7", "-level:P7"],
			["算法,recruitment:>=社招", "recruitment:>=社招"],
			["算法,company:星河 department:甲部", "company:星河 department:甲部"],
		])
			assert.throws(() => parseQuery(text ?? ""), {
				name: "DomainError",
				message: `「${group}」不成一条条件`,
			});
		const many = Array.from({ length: 13 }, (_, i) => `词${i}号`);
		assert.equal(parseQuery(many.slice(1).join()).length, 12);
		assert.throws(() => parseQuery(many.join()), /最多 12 条条件/);
	});
});
