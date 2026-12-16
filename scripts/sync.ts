import "@tanstack/react-start/server-only";
import { runTask } from "#/agents/corpus/tasks";
import { pool } from "#/platform/db";

const [flag, ...extra] = process.argv.slice(2);
if (
	extra.length ||
	(flag && flag !== "--people-only" && flag !== "--knowledge-only")
)
	throw new Error("用法：bun run sync [--people-only | --knowledge-only]");
const started = Date.now();
const run = await runTask("sync", {
	wait: true,
	part:
		flag === "--people-only"
			? "people"
			: flag === "--knowledge-only"
				? "knowledge"
				: "all",
	trigger: "cli",
	echo: (line) => console.log(line),
}).finally(() => pool.end());
if (!run) throw new Error("排队等锁的调用不会返回 null");

const seconds = Math.round((Date.now() - started) / 1000);
console.log(
	run.failure ? `\n同步失败，用时 ${seconds}s` : `\n完成，用时 ${seconds}s`,
);
if (run.failure) process.exit(1);
