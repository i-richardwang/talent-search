/**
 * 查询理解与真实检索执行验收（设 EVAL_SHOW_SQL=1 可打印每条条件的 SQL 与参数）。
 * 用法：bun run eval:understand [用例文件.json ...]（默认读取 evals/understand/*.json）
 *
 * 用例格式（JSON 数组，除 name/say 外均为可选）：
 *   { "name": "补充需求，去掉一条",
 *     "base": "推荐算法, +company:字节",   // 初始条件（单行查询语法，见 src/capabilities/search/query-syntax.ts）
 *     "history": ["HR：...", "你：..."],  // 历史对话（见 src/capabilities/search/history.ts）
 *     "say": "不用非得是字节",            // 本轮用户输入
 *     "drop": "+company:字节",            // 新查询中须移除的条件
 *     "has": "education:>=本科",          // 新查询中须包含等价条件（同强度且命中相同段/人）
 *     "add": ["+团队"],                   // 新增条件须提及的词（+ 为 boost，- 为 exclude）
 *     "tells": true, "asks": true, "quiet": true, // 是否须提示、追问或保持静默
 *     "choices": [["Web", "网页"]],       // 当前解释与追问选项须覆盖各词组之一
 *     "together": [["字节", "算法"]],     // 须写在同一新增条件中
 *     "apart": [["字节", "算法"]],        // 不得写在同一新增条件中
 *     "empty": true, "rewrite": true,     // empty 要求空条件；rewrite 允许不保留 base
 *     "includes": ["E1026"], "excludes": ["E1029"], "before": [["E1027", "E1026"]], // 工号或人员编号
 *     "evidence": { "E1026": { "months": 12, "place": "甲辰科技" } } }
 */

import "@tanstack/react-start/server-only";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { judgeSegments } from "#/agents/search/judge";
import { scoreEvidence } from "#/agents/search/scoring";
import { agentTools } from "#/agents/search/tools";
import { understand } from "#/agents/search/understand";
import { deriveProgress } from "#/capabilities/corpus/tasks";
import { compileConditions } from "#/capabilities/search/compile";
import { companyFacts, streamFacts } from "#/capabilities/search/discover";
import { execute, selection } from "#/capabilities/search/execute";
import {
	contentKey,
	labelsInSentence,
	type QueryCondition,
} from "#/capabilities/search/query";
import { parseQuery } from "#/capabilities/search/query-syntax";
import { type RecordStep, reader } from "#/capabilities/search/reading";
import { vocabulary } from "#/capabilities/search/search";
import { changesOf, emptySpec } from "#/capabilities/search/spec";
import { createTurn, deleteSearch } from "#/capabilities/search/turn-store";
import { RESULT_MAX } from "#/capabilities/search/weights";
import { internalWordsIn } from "#/kernel/internal-words";
import { ORG_SEPARATOR } from "#/kernel/org";
import { db, pool } from "#/platform/db";
import { authUser } from "#/platform/db/schema";
import { withReadSnapshot } from "#/platform/db/snapshot";

const PEOPLE_COUNT =
	/\d+\s*(人|位|名)|[一二两三四五六七八九十百千万几多]+(个人|位|名)/;

type Mode = QueryCondition["mode"];

type Case = {
	name: string;
	base: QueryCondition[];
	history: string[];
	say: string;
	drop: QueryCondition[];
	has: QueryCondition[];
	add: { mode: Mode; word: string }[];
	tells: boolean;
	asks: boolean;
	choices: string[][];
	quiet: boolean;
	together: string[][];
	apart: string[][];
	empty: boolean;
	rewrite: boolean;
	includes: string[];
	excludes: string[];
	before: [string, string][];
	evidence: Record<string, { months?: number; place?: string }>;
};

const strings = (value: unknown): value is string[] =>
	Array.isArray(value) &&
	value.every((x) => typeof x === "string" && Boolean(x.trim()));

function loadCases(file: string): Case[] {
	const data: unknown = JSON.parse(readFileSync(file, "utf8"));
	if (!Array.isArray(data) || data.length === 0)
		throw new Error(`${file}：应是一个非空 JSON 数组，格式见文件头注释`);
	return data.map((raw, i) => {
		const c = (raw ?? {}) as Record<string, unknown>;
		const where = `${file} 第 ${i + 1} 个用例`;
		if (typeof c.name !== "string" || !c.name.trim())
			throw new Error(`${where}：name 必须是非空字符串`);
		if (typeof c.say !== "string" || !c.say.trim())
			throw new Error(`${where}：say 必须是非空字符串`);
		const syntax = (key: string) => {
			const value = c[key];
			if (value === undefined) return [];
			const parsed = typeof value === "string" ? parseQuery(value) : [];
			if (parsed.length === 0)
				throw new Error(`${where}：${key} 解析不出任何条件`);
			return compileConditions(parsed).conditions;
		};
		// 单行查询语法不含判据，须补全默认判据以匹配对话条件格式，避免模型沿用时因补写判据被判定为修改
		const conversational = (conditions: QueryCondition[]) =>
			conditions.map((c) =>
				c.seek && !c.seek.criterion
					? {
							...c,
							seek: {
								...c.seek,
								criterion: `本人做过${c.label}相关的工作；只是提到、配合的不算。`,
							},
						}
					: c,
			);
		const list = (key: string) => {
			const value = c[key] ?? [];
			if (!strings(value)) throw new Error(`${where}：${key} 只能是字符串数组`);
			return value.map((x) => x.trim());
		};
		const add = list("add").map((word) =>
			word.startsWith("+")
				? { mode: "boost" as const, word: word.slice(1) }
				: word.startsWith("-")
					? { mode: "exclude" as const, word: word.slice(1) }
					: { mode: "must" as const, word },
		);
		const groups = (key: string, size?: number, minimum = 2) => {
			const value = c[key] ?? [];
			if (
				!Array.isArray(value) ||
				!value.every(
					(g) =>
						strings(g) &&
						(size === undefined ? g.length >= minimum : g.length === size),
				)
			)
				throw new Error(
					`${where}：${key} 只能是字符串数组的数组，每组${size ? ` ${size} 个` : `至少 ${minimum} 个`}词`,
				);
			return value as string[][];
		};
		const evidence = (c.evidence ?? {}) as Case["evidence"];
		if (typeof evidence !== "object" || Array.isArray(evidence))
			throw new Error(`${where}：evidence 是工号到 { months, place } 的对象`);
		const parsed: Case = {
			name: c.name.trim(),
			base: conversational(syntax("base")),
			history: list("history"),
			say: c.say.trim(),
			drop: conversational(syntax("drop")),
			has: syntax("has"),
			add,
			tells: c.tells === true,
			asks: c.asks === true,
			choices: groups("choices", undefined, 1),
			quiet: c.quiet === true,
			together: groups("together"),
			apart: groups("apart"),
			empty: c.empty === true,
			rewrite: c.rewrite === true,
			includes: list("includes"),
			excludes: list("excludes"),
			before: groups("before", 2) as [string, string][],
			evidence,
		};
		const checks = [
			parsed.add.length,
			parsed.tells,
			parsed.asks,
			parsed.choices.length,
			parsed.quiet,
			parsed.drop.length,
			parsed.has.length,
			parsed.empty,
			parsed.includes.length,
			parsed.excludes.length,
			parsed.before.length,
			Object.keys(parsed.evidence).length,
		];
		if (!checks.some(Boolean))
			throw new Error(
				`${where}：至少要有 add、drop、has、tells、asks、choices、quiet、empty、includes、excludes、before、evidence 之一`,
			);
		return parsed;
	});
}

const args = process.argv.slice(2);
const dir = join("evals", "understand");
const files =
	args.length > 0
		? args
		: readdirSync(dir)
				.filter((f) => f.endsWith(".json"))
				.map((f) => join(dir, f));
if (files.length === 0) throw new Error(`${dir} 下没有用例文件`);
const cases = files.flatMap(loadCases);

const norm = (word: string) =>
	word.normalize("NFKC").toLowerCase().replace(/\s/g, "");

/** 排除仅作展示的 label，避免否定表述误命中。 */
function wordsOf(c: QueryCondition): string[] {
	return [
		...(c.seek ? [...c.seek.patterns, c.seek.criterion ?? ""] : []),
		...Object.values(c.params ?? {}).filter(
			(v): v is string => typeof v === "string",
		),
		...[...c.where.matchAll(/'((?:[^']|'')*)'/g)].map((m) => m[1] ?? ""),
	];
}
const mentions = (c: QueryCondition, word: string) =>
	wordsOf(c).some((w) => norm(w).includes(norm(word)));

async function selectedBy(c: QueryCondition): Promise<string> {
	const [one] = await selection({ conditions: [c] });
	if (!one?.selected) throw new Error(one?.problem ?? "这条条件没有跑");
	return one.selected.join(",");
}

const EVAL_ACCOUNT = "eval";

let failed = 0;
try {
	const { done, total } = await deriveProgress();
	if (done !== total)
		throw new Error(
			"人才库还有未解析的经历；先在验收库运行 derive，再验收名单，不能把尚未生成的短语当作无人匹配",
		);
	await db
		.insert(authUser)
		.values({
			id: EVAL_ACCOUNT,
			name: "验收脚本",
			email: "eval@users.invalid",
			username: EVAL_ACCOUNT,
		})
		.onConflictDoNothing();
	const { rows: orgs } = await withReadSnapshot("all", (client) =>
		client.query<{ org_path: string }>(
			`select distinct split_part(cur_dept_path, $1, 1) as org_path
			 from person_card where cur_dept_path <> ''`,
			[ORG_SEPARATOR],
		),
	);
	await pool.query(
		`insert into account_scope (user_id, org_path)
		 select $1, unnest($2::text[]) on conflict do nothing`,
		[EVAL_ACCOUNT, orgs.map(({ org_path }) => org_path)],
	);
	const scope = { account: EVAL_ACCOUNT };
	const facts = {
		vocab: await vocabulary(scope),
		streams: await streamFacts(scope),
		company: await companyFacts(scope),
	};
	for (const c of cases) {
		const problems: string[] = [];
		let summary = "";
		// 每个用例隔离在独立搜索链中以隔离经历判定结论，结束后清理
		const { turnId: rootTurnId } = await createTurn(EVAL_ACCOUNT, {
			kind: "spec",
			spec: emptySpec(),
		});
		try {
			const record: RecordStep = async (_step, persist) => {
				await persist?.(db);
			};
			const reading = reader({ rootTurnId, record, judge: judgeSegments });
			const result = await understand(
				c.say,
				{ ...facts, history: c.history },
				agentTools({ base: c.base, rootTurnId, record, reading }),
			);
			const read = await reading.read(result.query);
			// 核对名次的用例使用正式匹配分，核对名单和条件只需确认是否符合。
			if (c.before.length && read.kind === "read")
				await scoreEvidence(result.query, rootTurnId, record);
			const next = result.query.conditions;
			const sameAs = (a: QueryCondition) => (b: QueryCondition) =>
				contentKey(a) === contentKey(b);

			if (!c.rewrite)
				for (const kept of c.base)
					if (
						!c.drop.some(sameAs(kept)) &&
						!next.some((n) => n.id === kept.id && sameAs(kept)(n))
					)
						problems.push(`没保住「${kept.label}」`);
			for (const gone of c.drop)
				if (next.some(sameAs(gone))) problems.push(`没去掉「${gone.label}」`);
			for (const want of c.has) {
				const target = await selectedBy(want);
				const peers = next.filter(
					(n) => n.mode === want.mode && n.from === want.from,
				);
				let found = false;
				for (const n of peers)
					if ((await selectedBy(n).catch(() => null)) === target) {
						found = true;
						break;
					}
				if (!found)
					problems.push(`没有一条和「${want.label}」选中同样的段或人`);
			}

			const { added } = changesOf(c.base, next);
			for (const { mode, word } of c.add)
				if (!added.some((one) => one.mode === mode && mentions(one, word)))
					problems.push(`没加上「${word}」（${mode}）`);
			for (const group of c.together)
				if (!added.some((one) => group.every((word) => mentions(one, word))))
					problems.push(`「${group.join("」「")}」没写在同一条里`);
			for (const group of c.apart)
				if (
					added.some(
						(one) => group.filter((word) => mentions(one, word)).length > 1,
					)
				)
					problems.push(`「${group.join("」「")}」不该写在同一条里`);

			const notes = result.notes;
			const others = notes?.choices?.others ?? [];
			if ((c.tells || c.asks) && !notes) problems.push("没对 HR 说那句话");
			if (c.asks && others.length === 0) problems.push("没给可以选的回答");
			const choices = notes?.choices
				? [notes.choices.current, ...others.map((o) => o.label)]
				: [];
			for (const words of c.choices)
				if (
					!choices.some((label) =>
						words.some((w) => norm(label).includes(norm(w))),
					)
				)
					problems.push(`当前解释和选项没有说明「${words.join(" / ")}」`);
			if (c.quiet && notes) problems.push(`不该说话：${notes.says}`);
			if (c.empty && next.length > 0) problems.push("条件表应当是空的");
			const shown = notes
				? [
						notes.says,
						...(notes.choices ? [notes.choices.current] : []),
						...others.flatMap((o) => [
							o.label,
							...(o.detail ? [o.detail] : []),
						]),
					]
				: [];
			for (const line of [...shown, ...next.map((n) => n.label)]) {
				const leaked = internalWordsIn(line);
				if (leaked.length > 0)
					problems.push(
						`给 HR 看的话里有内部用词「${leaked.join("、")}」：${line}`,
					);
			}
			for (const line of shown)
				if (/[（）()[\]【】]/.test(line)) problems.push(`说明带括号：${line}`);
			// 禁止说明文案包含人数：模型仅见字面召回数，与最终确认名单人数不一致
			for (const line of shown)
				if (PEOPLE_COUNT.test(line)) problems.push(`说明里写了人数：${line}`);
			if (notes && /[。！？!?].+/.test(notes.says))
				problems.push(`那句话不止一句：${notes.says}`);

			const listed =
				c.includes.length +
					c.excludes.length +
					c.before.length +
					Object.keys(c.evidence).length >
				0;
			let roster = "";
			if (listed) {
				const outcome = await execute(
					{ conditions: next },
					rootTurnId,
					{},
					RESULT_MAX,
				);
				const positions = new Map<string, number>();
				const order = outcome.results.map(({ person }, index) => {
					positions.set(person.personId, index);
					if (person.empId) positions.set(person.empId, index);
					return person.empId || person.personId;
				});
				roster = `名单 ${outcome.total} 人${outcome.incomplete ? `（候选人没读完，列到 ${outcome.incomplete.above ?? "无"}）` : ""}：${order.slice(0, 12).join(" ")}${order.length > 12 ? " …" : ""}`;
				for (const id of c.includes)
					if (!positions.has(id)) problems.push(`名单上没有 ${id}`);
				for (const id of c.excludes)
					if (positions.has(id)) problems.push(`名单上不该有 ${id}`);
				for (const [a, b] of c.before) {
					const i = positions.get(a);
					const j = positions.get(b);
					if (i === undefined || j === undefined || i > j)
						problems.push(`${a} 没排在 ${b} 前面`);
				}
				for (const [id, want] of Object.entries(c.evidence)) {
					const index = positions.get(id);
					const row =
						outcome.order === "evidence" && index !== undefined
							? outcome.results[index]
							: undefined;
					if (!row) {
						problems.push(`${id} 没有证据行`);
						continue;
					}
					const months = row.basis.find((b) => b !== null)?.months;
					if (want.months !== undefined && months !== want.months)
						problems.push(
							`${id} 的累计是 ${months ?? "?"} 个月，应是 ${want.months}`,
						);
					const place = want.place;
					if (place) {
						const elsewhere = row.evidence.filter(
							(h) => !(h.company || h.department).includes(place),
						);
						if (elsewhere.length > 0)
							problems.push(
								`${id} 的证据有不在${place}的：${[...new Set(elsewhere.map((h) => h.company || h.department))].join("、")}`,
							);
					}
				}
			}

			summary = [
				labelsInSentence(next) || "（空）",
				...(notes ? [`说：${notes.says}`] : []),
				...(notes?.choices ? [`现在：${notes.choices.current}`] : []),
				...others.map(
					(o) => `可选：${o.label}${o.detail ? `——${o.detail}` : ""}`,
				),
				...(roster ? [roster] : []),
			].join(" | ");
			if (process.env.EVAL_SHOW_SQL)
				summary += next
					.map(
						(n) =>
							`\n     ${n.label}：${n.from} ${JSON.stringify(n.seek ?? {})} where ${n.where} ${JSON.stringify(n.params ?? {})}${n.minMonths ? ` ≥${n.minMonths}月` : ""}`,
					)
					.join("");
		} catch (e) {
			problems.push(e instanceof Error ? e.message : String(e));
		} finally {
			await deleteSearch(EVAL_ACCOUNT, rootTurnId);
		}
		if (problems.length > 0) failed++;
		console.log(`${problems.length === 0 ? "✓" : "✗"} ${c.name}`);
		if (summary) console.log(`   ${summary}`);
		for (const p of problems) console.log(`   ! ${p}`);
	}
	console.log(`\n${cases.length - failed}/${cases.length} 个用例通过`);
	if (failed > 0) process.exitCode = 1;
} finally {
	await pool.end();
}
