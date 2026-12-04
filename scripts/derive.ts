import "@tanstack/react-start/server-only";
import { pool } from "#/db";
import { runTask } from "#/server/tasks";

const started = Date.now();
const run = await runTask("derive", {
	trigger: "cli",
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
