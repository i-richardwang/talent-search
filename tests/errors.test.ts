import assert from "node:assert/strict";
import { test } from "node:test";
import { DrizzleQueryError } from "drizzle-orm/errors";
import { errorTrace } from "#/kernel/errors";

test("写进日志的异常只留类型、错误码与位置：查询参数、冲突的行和报错文本都不带", () => {
	const cause = Object.assign(new Error("合成某甲的那一行不合约束"), {
		code: "23514",
		constraint: "search_turn_state",
		detail: "Failing row contains (合成某甲)",
	});
	const trace = errorTrace(
		new DrizzleQueryError(
			"update search_turn set trace = $1",
			["合成某甲做过算法\n主导研发"],
			cause,
		),
	);
	assert.doesNotMatch(JSON.stringify(trace), /合成某甲|主导研发|update/);
	assert.partialDeepStrictEqual(trace, {
		name: "Error",
		cause: { name: "Error", code: "23514", constraint: "search_turn_state" },
	});
	assert.match(JSON.stringify(trace.at), /errors\.test\.ts/);
	assert.deepEqual(errorTrace("合成某甲"), { thrown: "string" });
});
