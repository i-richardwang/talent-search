import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { validateCommit } from "#/capabilities/search/commit-input";
import { claim } from "./conditions";

const boosted = claim("经理", { mode: "boost", off: "user" });

describe("提交查询的服务端边界", () => {
	test("两种输入各自只接受自己的形状", () => {
		assert.deepEqual(
			validateCommit({ input: { kind: "sentence", text: " 算法 " } }),
			{
				from: undefined,
				input: { kind: "sentence", text: "算法" },
			},
		);
		assert.deepEqual(
			validateCommit({
				input: {
					kind: "spec",
					spec: {
						conditions: [boosted],
					},
				},
			}),
			{
				from: undefined,
				input: {
					kind: "spec",
					spec: {
						conditions: [boosted],
					},
				},
			},
		);
	});

	test("未知类型和非字符串查询不能落成垃圾条件", () => {
		assert.throws(
			() => validateCommit({ input: { kind: "unknown", q: "算法" } }),
			/查询格式无效/,
		);
		assert.throws(
			() => validateCommit({ input: { kind: "spec", spec: {} } }),
			/查询格式无效/,
		);
	});
	test("形状校验保留显式空表；有一条无效就整份拒收，不去掉它照样提交", () => {
		const request = {
			from: "seen",
			input: { kind: "spec", spec: { conditions: [] } },
		};
		assert.deepEqual(validateCommit(request), request);
		assert.throws(
			() =>
				validateCommit({
					input: { kind: "spec", spec: { query: { conditions: [] } } },
				}),
			/查询格式无效/,
		);
		assert.throws(
			() =>
				validateCommit({
					input: { kind: "spec", spec: { conditions: [boosted, {}] } },
				}),
			/第 2 条搜索条件无效/,
		);
		assert.throws(
			() =>
				validateCommit({
					input: {
						kind: "spec",
						spec: {
							conditions: [
								boosted,
								{
									...boosted,
									id: "blank",
									label: "什么都没说",
									seek: { patterns: [], criterion: "" },
								},
							],
						},
					},
				}),
			/搜索条件「什么都没说」无效/,
		);
	});

	test("直接交来的 SQL 不收：条件只认判断树", () => {
		const { predicate: _, ...head } = boosted;
		for (const one of [
			{ ...head, where: "true" },
			{ ...head, predicate: { kind: "sql", text: "true" } },
		])
			assert.throws(
				() =>
					validateCommit({
						input: { kind: "spec", spec: { conditions: [one] } },
					}),
				/搜索条件「.+」无效/,
			);
	});
});
