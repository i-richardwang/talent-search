import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { validateCommit } from "#/capabilities/search/commit-input";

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
						conditions: [
							{
								about: "experience",
								mode: "boost",
								what: ["经理"],
								off: "user",
							},
						],
					},
				},
			}),
			{
				from: undefined,
				input: {
					kind: "spec",
					spec: {
						conditions: [
							{
								about: "experience",
								mode: "boost",
								what: ["经理"],
								off: "user",
							},
						],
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
	test("形状校验保留显式空表，拒绝全部无效的条件", () => {
		for (const spec of [{ conditions: [] }, { query: { conditions: [] } }]) {
			const request = { from: "seen", input: { kind: "spec", spec } };
			assert.deepEqual(validateCommit(request), request);
		}
		assert.throws(
			() =>
				validateCommit({
					input: { kind: "spec", spec: { query: null, conditions: [] } },
				}),
			/查询格式无效/,
		);
		assert.throws(
			() =>
				validateCommit({ input: { kind: "spec", spec: { conditions: [{}] } } }),
			/搜索条件无效/,
		);
		assert.throws(
			() =>
				validateCommit({
					input: {
						kind: "spec",
						spec: {
							query: {
								conditions: [
									{
										label: "做过设备巡检",
										from: "experience",
										mode: "must",
										where: "true",
										seek: { patterns: [], criterion: "" },
									},
								],
							},
						},
					},
				}),
			/搜索条件无效/,
		);
	});
});
