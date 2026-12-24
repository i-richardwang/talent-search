/**
 * 检索与排序质量验收（不含查询理解，经历词按字面召回计入）。
 * 用法：bun run eval [用例文件.json ...]（默认读取 evals/search/*.json）
 *
 * 用例格式（JSON 数组）：
 *   { "name": "找有支付风控经验的人",
 *     "query": "支付/风控 kind:external,+带团队", // 单行查询语法，见 src/capabilities/search/query-syntax.ts
 *     "expect": ["E1001", "E2042"],            // 须召回的工号
 *     "reject": ["E3007"] }                    // 可选：不得召回的工号
 */
import "@tanstack/react-start/server-only";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseQuery } from "#/capabilities/search/query-syntax";
import { search } from "#/capabilities/search/search";
import { overflowText } from "#/kernel/search/empty";
import { RESULT_MAX } from "#/kernel/search/weights";
import { pool } from "#/platform/db";

type Case = { name: string; query: string; expect: string[]; reject: string[] };

function loadCases(file: string): Case[] {
	const data: unknown = JSON.parse(readFileSync(file, "utf8"));
	if (!Array.isArray(data) || data.length === 0)
		throw new Error(`${file}：应是一个非空 JSON 数组，格式见文件头注释`);
	return data.map((raw, i) => {
		const c = (raw ?? {}) as Record<string, unknown>;
		const where = `${file} 第 ${i + 1} 个用例`;
		if (typeof c.name !== "string" || !c.name.trim())
			throw new Error(`${where}：name 必须是非空字符串`);
		const name = c.name.trim();
		if (typeof c.query !== "string" || parseQuery(c.query).length === 0)
			throw new Error(`${where}「${name}」：query 解析不出任何条件`);
		const rawExpect = c.expect;
		if (
			!Array.isArray(rawExpect) ||
			rawExpect.length === 0 ||
			!rawExpect.every(
				(x): x is string => typeof x === "string" && Boolean(x.trim()),
			)
		)
			throw new Error(
				`${where}「${name}」：expect 至少要有一个已确认的工号——没有期望的用例无法衡量`,
			);
		const expect = rawExpect.map((x) => x.trim());
		if (new Set(expect).size !== expect.length)
			throw new Error(`${where}「${name}」：expect 里有重复工号`);
		const rawReject = c.reject ?? [];
		if (
			!Array.isArray(rawReject) ||
			!rawReject.every(
				(x): x is string => typeof x === "string" && Boolean(x.trim()),
			)
		)
			throw new Error(`${where}「${name}」：reject 只能是工号数组`);
		const reject = rawReject.map((x) => x.trim());
		if (reject.some((id) => expect.includes(id)))
			throw new Error(`${where}「${name}」：同一个工号不能既 expect 又 reject`);
		return { name, query: c.query, expect, reject };
	});
}

const args = process.argv.slice(2);
let files: string[];
if (args.length > 0) {
	files = args;
} else {
	try {
		files = readdirSync(join("evals", "search"))
			.filter((f) => f.endsWith(".json"))
			.map((f) => join("evals", "search", f));
	} catch {
		throw new Error(
			"evals/search/ 目录不存在。仓库自带 evals/search/sample.json；真实评估用例放进同目录即可（不进版本库）",
		);
	}
}
if (files.length === 0) throw new Error("evals/search/ 下没有用例文件");

const cases: Case[] = files.flatMap(loadCases);

let recalled = 0;
let expected = 0;
let intruded = 0;
try {
	for (const c of cases) {
		const outcome = await search(
			{ conditions: parseQuery(c.query) },
			null,
			{},
			RESULT_MAX,
		);
		if (outcome.order === "unlisted")
			throw new Error(`${c.name}：${overflowText(outcome.overflow)}`);
		if (outcome.order === "person")
			throw new Error(`${c.name}：用例得有经历主张，只有人的条件排不出名次`);
		if (outcome.verifiable) throw new Error("关键词检索不应触发经历核验");
		const { results, total } = outcome;
		const rankOf = new Map(
			results.flatMap((r, i) =>
				[r.person.empId, r.person.personId].map((id) => [id, i + 1] as const),
			),
		);
		const found = c.expect.filter((id) => rankOf.has(id));
		const intruders = c.reject.filter((id) => rankOf.has(id));
		recalled += found.length;
		expected += c.expect.length;
		intruded += intruders.length;
		const marks = [
			...c.expect.map((id) =>
				rankOf.has(id) ? `${id}@${rankOf.get(id)}` : `${id}✗`,
			),
			...intruders.map((id) => `${id}!@${rankOf.get(id)}`),
		].join(" ");
		const ok = found.length === c.expect.length && intruders.length === 0;
		console.log(
			`${ok ? "✓" : "✗"} ${c.name}` +
				`  召回 ${found.length}/${c.expect.length}` +
				(c.reject.length > 0
					? `，误召 ${intruders.length}/${c.reject.length}`
					: "") +
				`，命中 ${total} 人`,
		);
		console.log(`   ${marks}`);
	}
	console.log(
		`\n总召回 ${recalled}/${expected}（${expected ? Math.round((recalled / expected) * 100) : 0}%），误召 ${intruded}，共 ${cases.length} 个用例`,
	);
	if (recalled !== expected || intruded > 0) process.exitCode = 1;
} finally {
	await pool.end();
}
