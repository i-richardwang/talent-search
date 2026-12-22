/**
 * 词表整理质量验收（按筛选栏展开口径评估：同义写法与下级细分均计入召回）。
 * 用法：
 *   bun run eval:review [用例文件.json ...]    # 默认读取 evals/review/*.json，调用内置模型
 *   bun run eval:review --export 文件.json     # 导出判定指南与题目给外部判定方
 *   bun run eval:review --answers 答案.json    # 对外部判定方的 [{ name, judgments }] 打分
 *
 * 用例格式（JSON 数组）：
 *   { "name": "数据分析",
 *     "words": [{ "word": "数据分析", "people": 40 }, { "word": "销售数据分析", "people": 6 }],
 *     "found": [["数据分析", "销售数据分析"]],    // 筛选前词须召回后词
 *     "notFound": [["销售数据分析", "数据分析"]], // 筛选前词不得召回后词
 *     "excluded": ["策略会"] }                   // 须排除的非能力词
 */

import "@tanstack/react-start/server-only";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import type { Member, Question } from "#/capabilities/corpus/judgment";
import { GUIDE } from "#/capabilities/corpus/review-guide";
import {
	conform,
	place,
	rename,
	type Table,
} from "#/capabilities/corpus/vocabulary-rules";
import { withEvaluation } from "./evaluation/database";

type Case = {
	name: string;
	words: Member[];
	found: [string, string][];
	notFound: [string, string][];
	excluded: string[];
};

const pairs = (value: unknown): value is [string, string][] =>
	Array.isArray(value) &&
	value.every(
		(p) =>
			Array.isArray(p) &&
			p.length === 2 &&
			p.every((x) => typeof x === "string" && x.length > 0),
	);

function loadCases(file: string): Case[] {
	const data: unknown = JSON.parse(readFileSync(file, "utf8"));
	if (!Array.isArray(data) || data.length === 0)
		throw new Error(`${file}：应是一个非空 JSON 数组，格式见文件头注释`);
	return data.map((raw, i) => {
		const c = (raw ?? {}) as Record<string, unknown>;
		const where = `${file} 第 ${i + 1} 个用例`;
		if (typeof c.name !== "string" || !c.name.trim())
			throw new Error(`${where}：name 必须是非空字符串`);
		const words = c.words;
		if (
			!Array.isArray(words) ||
			words.length < 2 ||
			!words.every(
				(m) =>
					typeof m === "object" &&
					m !== null &&
					typeof (m as Member).word === "string" &&
					typeof (m as Member).people === "number",
			)
		)
			throw new Error(
				`${where}「${c.name}」：words 至少两项，每项 { word, people }`,
			);
		const found = c.found ?? [];
		const notFound = c.notFound ?? [];
		const excluded = c.excluded ?? [];
		if (!pairs(found) || !pairs(notFound))
			throw new Error(`${where}「${c.name}」：found 和 notFound 是词对的数组`);
		if (
			!Array.isArray(excluded) ||
			!excluded.every((word) => typeof word === "string")
		)
			throw new Error(`${where}「${c.name}」：excluded 是词的数组`);
		if (found.length + notFound.length + excluded.length === 0)
			throw new Error(`${where}「${c.name}」：没有答案的用例无法衡量`);
		const known = new Set((words as Member[]).map((m) => m.word));
		for (const word of [
			...[...found, ...notFound].map(([, word]) => word),
			...excluded,
		])
			if (!known.has(word))
				throw new Error(
					`${where}「${c.name}」：答案里的「${word}」不在 words 里`,
				);
		return {
			excluded,
			found,
			name: c.name,
			notFound,
			words: words as Member[],
		};
	});
}

const { values: flags, positionals } = parseArgs({
	allowPositionals: true,
	options: { answers: { type: "string" }, export: { type: "string" } },
});
const dir = join("evals", "review");
const files =
	positionals.length > 0
		? positionals
		: readdirSync(dir)
				.filter((f) => f.endsWith(".json"))
				.map((f) => join(dir, f));
if (files.length === 0) throw new Error(`${dir} 下没有用例文件`);
const cases = files.flatMap(loadCases);
if (new Set(cases.map((c) => c.name)).size !== cases.length)
	throw new Error("用例名重复：外部判定方的回答按用例名对应");

const questionsOf = (c: Case): Question[] =>
	c.words.map((one) => ({
		...one,
		writers: one.people,
		near: c.words.filter((other) => other.word !== one.word),
	}));

if (flags.export) {
	writeFileSync(
		flags.export,
		`${JSON.stringify(
			{
				guide: GUIDE,
				cases: cases.map((c) => ({ name: c.name, words: questionsOf(c) })),
			},
			null,
			"\t",
		)}\n`,
	);
	console.log(`写出 ${cases.length} 个用例到 ${flags.export}`);
	process.exit(0);
}

function answersFrom(file: string): (unknown | undefined)[][] {
	const data: unknown = JSON.parse(readFileSync(file, "utf8"));
	if (!Array.isArray(data))
		throw new Error(`${file}：应是 [{ name, judgments }] 数组`);
	const byName = new Map<string, Map<string, unknown>>();
	for (const item of data) {
		if (typeof item?.name !== "string" || !Array.isArray(item.judgments))
			continue;
		const byWord = new Map<string, unknown>();
		for (const judgment of item.judgments)
			if (typeof judgment?.word === "string")
				byWord.set(judgment.word, judgment);
		byName.set(item.name, byWord);
	}
	return cases.map((c) =>
		c.words.map((one) => byName.get(c.name)?.get(one.word)),
	);
}

function answersFromModel() {
	return withEvaluation(({ evaluateReview }) =>
		evaluateReview(cases.map(questionsOf), console.error),
	);
}

const UNCLICKABLE = /(能力|相关|工作|事务|方面|类$|等$)/;

function carries(table: Table, query: string, word: string): boolean {
	const canonical = (w: string) => table.get(w)?.canonical ?? w;
	const target = canonical(query);
	const seen = new Set<string>();
	let at: string | null = canonical(word);
	while (at !== null && !seen.has(at)) {
		if (at === target) return true;
		seen.add(at);
		const parent: string | null = table.get(at)?.parent ?? null;
		at = parent === null ? null : canonical(parent);
	}
	return false;
}

let found = 0;
let missed = 0;
let notFound = 0;
let mixed = 0;
let kept = 0;
let dropped = 0;
let unclickable = 0;
const names = new Set<string>();
let failed = 0;
const answers = flags.answers
	? answersFrom(flags.answers)
	: await answersFromModel();
for (const [index, c] of cases.entries()) {
	const problems: string[] = [];
	const table: Table = new Map();
	const writers = new Map(c.words.map((one) => [one.word, one.people]));
	const unanswered: string[] = [];
	for (const [at, question] of questionsOf(c).entries()) {
		const verdict = conform(
			answers[index]?.[at],
			question.word,
			question.near.map((one) => one.word),
		);
		if (verdict) place(table, question.word, verdict, new Date());
		else unanswered.push(question.word);
	}
	rename(table, writers);
	if (unanswered.length) problems.push(`漏答 ${unanswered.join("、")}`);
	const lost = c.found.filter(([q, w]) => !carries(table, q, w));
	found += c.found.length;
	missed += lost.length;
	if (lost.length)
		problems.push(`漏人 ${lost.map(([q, w]) => `点${q}不带${w}`).join("、")}`);
	const wrong = c.notFound.filter(([q, w]) => carries(table, q, w));
	notFound += c.notFound.length;
	mixed += wrong.length;
	if (wrong.length)
		problems.push(`混人 ${wrong.map(([q, w]) => `点${q}带出${w}`).join("、")}`);
	const gone = c.words
		.map((one) => one.word)
		.filter((word) => table.get(word)?.excluded);
	const stayed = c.excluded.filter((word) => !gone.includes(word));
	kept += stayed.length;
	if (stayed.length) problems.push(`没删掉 ${stayed.join("、")}`);
	const lostWords = gone.filter((word) => !c.excluded.includes(word));
	dropped += lostWords.length;
	if (lostWords.length) problems.push(`误删 ${lostWords.join("、")}`);
	const bad: string[] = [];
	for (const decision of table.values()) {
		const parent = decision.parent;
		if (parent === null) continue;
		names.add(parent);
		if ([...parent].length > 8 || UNCLICKABLE.test(parent)) bad.push(parent);
	}
	unclickable += bad.length;
	if (bad.length) problems.push(`归属名不像能力词 ${bad.join("、")}`);
	const said = c.words
		.map(({ word }) => {
			if (unanswered.includes(word)) return `${word}（漏答）`;
			const decision = table.get(word);
			if (decision?.excluded) return `${word}✗`;
			const canonical = decision?.canonical ?? word;
			const parent = table.get(canonical)?.parent;
			return `${word}${canonical === word ? "" : `=${canonical}`}${parent ? `∈${parent}` : ""}`;
		})
		.join(" | ");
	console.log(`${problems.length ? "✗" : "✓"} ${c.name}  ${said}`);
	if (problems.length) {
		failed++;
		console.log(`   ${problems.join("；")}`);
	}
}
const expected = cases.reduce((sum, c) => sum + c.excluded.length, 0);
console.log(
	`\n混人 ${mixed}/${notFound}，漏人 ${missed}/${found}，没删掉 ${kept}/${expected}，误删 ${dropped}，` +
		`归属名不像能力词 ${unclickable}，起了 ${names.size} 个不同的归属名，` +
		`${failed} 个用例没过，共 ${cases.length} 个`,
);
if (failed > 0) process.exitCode = 1;
