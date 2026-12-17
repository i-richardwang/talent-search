import "@tanstack/react-start/server-only";
import { parseArgs } from "node:util";
import { runTask } from "#/agents/corpus/tasks";
import { pool } from "#/platform/db";

const { values } = parseArgs({
	options: {
		"retry-failed": { type: "boolean" },
		"refresh-extract": { type: "boolean" },
		"refresh-align": { type: "boolean" },
		limit: { type: "string" },
	},
});
const retryFailed = values["retry-failed"];
const refreshExtract = values["refresh-extract"];
const refreshAlign = values["refresh-align"];
const refresh = retryFailed || refreshExtract || refreshAlign;
const limit = values.limit === undefined ? undefined : Number(values.limit);
if (
	limit !== undefined &&
	(!refresh ||
		!/^[1-9]\d*$/.test(values.limit ?? "") ||
		!Number.isSafeInteger(limit))
)
	throw new Error("--limit 需要与刷新参数一起使用，且必须为正整数");

const started = Date.now();
const run = await runTask("derive", {
	trigger: "cli",
	refresh: refresh
		? { retryFailed, refreshExtract, refreshAlign, limit }
		: undefined,
	echo: (line) => console.log(line),
}).finally(() => pool.end());

if (!run) {
	console.error("已经有一个语料侧的任务在跑");
	process.exit(1);
}

const seconds = Math.round((Date.now() - started) / 1000);
console.log(
	run.failure ? `\n解析失败，用时 ${seconds}s` : `\n完成，用时 ${seconds}s`,
);
if (run.failure) process.exit(1);
