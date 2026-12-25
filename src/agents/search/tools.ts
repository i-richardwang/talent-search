import "@tanstack/react-start/server-only";
import { tool } from "ai";
import { z } from "zod";
import {
	discover,
	discoverInput,
	normalizeMatch,
} from "#/capabilities/search/discover";
import { probe as probeQuery, type Whole } from "#/capabilities/search/execute";
import { findPhrases } from "#/capabilities/search/search";
import { SearchTerms } from "#/capabilities/search/terms";
import { assessmentSpec } from "#/capabilities/search/verdict";
import { DomainError } from "#/kernel/errors";
import { internalWordsIn } from "#/kernel/internal-words";
import type { Overflow } from "#/kernel/search/empty";
import {
	type Submission,
	submissionSchema,
	type Understood,
	unanswered,
	understood,
} from "#/kernel/search/intent";
import {
	CONDITION_MAX,
	contentKey,
	type DraftCondition,
	identityKey,
	isLegacy,
	type QueryCondition,
	readDraft,
	readWhereDraft,
	type SearchSpec,
	type WhereDraft,
} from "#/kernel/search/query";
import type {
	Discovery,
	DiscoveryTrace,
	FoundTrace,
	PatternFinding,
	Probe,
	SubmitIssue,
	TraceStep,
} from "#/kernel/search/trace";
import { conditionFromWhere } from "#/platform/db/sandbox";

export const SUBMIT = "submit" as const;

const FOUND_SHOWN = 8;

/**
 * 名单出不来时说清宽在哪里；试跑与提交共用。一律可以原样重交：宽是 HR 的原话时由名单页请他收窄，
 * 模型不替他加限定。
 */
function tooBroad(overflow: Overflow): Problem[] {
	if (overflow.kind === "overflowPopulation")
		return [
			{
				kind: "tooBroad",
				subject: null,
				message:
					"符合条件的人太多，名单出不来，不是没有这样的人：现在没有一条必须满足的 seek 把范围圈小。HR 说过的要求有漏写的就补上；都写全了就照原样再提交，名单上会请 HR 再补一句，不要替 HR 加要求",
			},
		];
	return overflow.conditions.map((c) => ({
		kind: "tooBroad",
		subject: c.label,
		message: `「${c.label}」找出的经历太多，名单出不来，不是没有这样的人：正则写得比 HR 的要求宽、或漏写了他说过的限定就改；HR 的要求本来就这么宽就照原样再提交，名单上会请 HR 收窄，不要替 HR 加限定`,
	}));
}

const together = (problem: string) => `整份条件合起来没跑成：${problem}`;

/** 有条件没写成时，试跑的不是完整的表，合起来的结果不作数。 */
const wholeOf = (
	{ whole }: Trial,
	refused: readonly Refused[],
): Whole | Record<string, never> =>
	refused.length === 0 && whole ? whole : {};

function probeReply(tried: Trial, refused: readonly Refused[]) {
	const whole = wholeOf(tried, refused);
	return {
		conditions: [
			...tried.conditions.map(({ condition: { label, mode }, ...result }) => ({
				label,
				mode,
				...result,
			})),
			...refused,
		],
		...("overflow" in whole
			? { tooBroad: tooBroad(whole.overflow).map((b) => b.message) }
			: "problem" in whole
				? { problem: together(whole.problem) }
				: whole),
	};
}

function probeTrace(tried: Trial, refused: readonly Refused[]): Probe {
	const whole = wholeOf(tried, refused);
	return {
		conditions: [
			...tried.conditions.map(({ condition: { label, mode }, ...result }) => ({
				label,
				mode,
				people: "people" in result ? result.people : null,
			})),
			...refused.map(({ label, mode }) => ({ label, mode, people: null })),
		],
		total: "total" in whole ? whole.total : null,
		...("overflow" in whole && { tooBroad: true }),
		...("problem" in whole && { failed: true }),
	};
}

function foundTrace(finding: PatternFinding): FoundTrace {
	if ("problem" in finding) return { problem: true };
	return {
		phrases: finding.phrases,
		...(finding.descriptionPeople ? { descriptionMatched: true } : {}),
		...(finding.placePeople ? { placeMatched: true } : {}),
		top: finding.top.slice(0, FOUND_SHOWN).map((m) => m.name),
	};
}

function discoveryTrace(discovery: Discovery): DiscoveryTrace {
	switch (discovery.kind) {
		case "overview":
			return {
				kind: "overview",
				streams: discovery.streams.map(({ label, first }) => ({
					label,
					first,
				})),
			};
		case "values":
			return {
				kind: "values",
				subject: discovery.subject,
				values: discovery.values.map((v) => v.name),
				...(discovery.suppressed > 0 && { suppressed: discovery.suppressed }),
			};
		case "names":
			return {
				kind: "names",
				subject: discovery.subject,
				found: discovery.found.map((f) => ({
					query: f.query,
					values: f.values.map((v) => v.name),
					...(f.people > 0 && f.values.length === 0
						? { matched: true as const }
						: {}),
				})),
			};
		case "problem":
			return { kind: "problem" };
	}
}

type Refused = Pick<WhereDraft, "label" | "mode"> & { problem: string };

/** 模型写的条件在这里变成判断树；写不成的逐条说明怎么改，一条都不悄悄丢，也不进入后面的任何一步。 */
async function lowered(
	written: Submission["conditions"],
	base: readonly QueryCondition[],
	terms?: SearchTerms,
): Promise<{ drafts: DraftCondition[]; refused: Refused[] }> {
	const ids = new Set(written.map((c) => c.id));
	const room =
		CONDITION_MAX - base.filter((c) => isLegacy(c) && !ids.has(c.id)).length;
	const drafts: DraftCondition[] = [];
	const refused: Refused[] = [];
	for (const [i, one] of written.entries()) {
		const refuse = (problem: string) =>
			refused.push({ label: one.label, mode: one.mode, problem });
		if (i >= room) {
			refuse(`一次最多写 ${room} 条，这是第 ${i + 1} 条：和别的合并，或去掉`);
			continue;
		}
		const draft = readWhereDraft(one);
		if (!draft.ok) {
			refuse(draft.problem);
			continue;
		}
		const read = await conditionFromWhere(draft.value);
		if (!read.ok) refuse(read.problem);
		else if (!terms) drafts.push(read.condition);
		else {
			try {
				const bound = readDraft(terms.bind(read.condition));
				if (bound.ok) drafts.push(bound.value);
				else refuse(bound.problem);
			} catch (error) {
				if (!(error instanceof DomainError)) throw error;
				refuse(error.message);
			}
		}
	}
	return { drafts, refused };
}

export async function trial(spec: SearchSpec, rootTurnId: string) {
	const { conditions, whole } = await probeQuery(spec, rootTurnId);
	const byId = new Map(spec.conditions.map((c) => [c.id, c]));
	return {
		conditions: conditions.flatMap(({ id, ...result }) => {
			const condition = byId.get(id);
			return condition ? [{ condition, ...result }] : [];
		}),
		whole,
	};
}

export type Trial = Awaited<ReturnType<typeof trial>>;

type Problem = SubmitIssue & { message: string };

type Checked = { result: Understood; hard: Problem[]; soft: Problem[] };

/** 原样显示给 HR 的每一句话。 */
function shownTexts({ spec, notes }: Understood) {
	const { current, others } = notes?.choices ?? { current: null, others: [] };
	return [
		...spec.conditions.map((c) => ({ where: "label", text: c.label })),
		{ where: "note 的 says", text: notes?.says },
		{ where: "note 的 current", text: current },
		...others.flatMap((o) => [
			{ where: "note 的 options 里的 label", text: o.label },
			{ where: "note 的 options 里的 detail", text: o.detail },
		]),
	].flatMap(({ where, text }) => (text ? [{ where, text }] : []));
}

async function checkSubmission(
	submitted: Submission,
	base: readonly QueryCondition[],
	rootTurnId: string,
	said: string,
	terms?: SearchTerms,
): Promise<Checked> {
	const { drafts, refused } = await lowered(submitted.conditions, base, terms);
	let note = submitted.note;
	if (terms && note) {
		try {
			note = terms.map(note, true);
		} catch (error) {
			if (!(error instanceof DomainError)) throw error;
			return {
				result: understood(drafts, null, base),
				hard: [{ kind: "form", subject: null, message: error.message }],
				soft: [],
			};
		}
	}
	const result = understood(drafts, note, base);
	if (terms) result.spec = assessmentSpec(result.spec, terms.values);
	const table = result.spec.conditions;
	const known = new Set(base.map(identityKey));
	const isNew = (c: QueryCondition) => !known.has(identityKey(c));
	const hard = new Map<string, Problem>();
	const soft = new Map<string, Problem>();
	const add = (to: Map<string, Problem>, problem: Problem) =>
		to.set(problem.message, problem);
	if ((submitted.note?.options.length ?? 0) > 0 && !result.notes?.choices)
		add(hard, {
			kind: "form",
			subject: null,
			message:
				"note 的 options 一项都用不上：写了 options 就要写 current，说现在这份条件是按哪种理解找的；每一项的 label 是 HR 会说的另一句回答",
		});
	for (const { where, text } of shownTexts(result)) {
		// HR 自己说过的词是业务用语：要找做过大模型的人，条件里就得写模型。
		const leaked = internalWordsIn(text).filter((word) => !said.includes(word));
		if (leaked.length > 0)
			add(hard, {
				kind: "wording",
				// 避免将泄漏的内部术语写入面向用户的 trace（见 `SubmitIssue`）
				subject: null,
				message: `${where}「${text}」原样显示给 HR，不要用「${leaked.join("、")}」这样的词`,
			});
	}
	for (const c of table) {
		if (c.seek && !c.seek.criterion && isNew(c))
			add(hard, {
				kind: "form",
				subject: c.label,
				message: `「${c.label}」的 seek 没写 criterion：写清楚什么样的经历算、什么不算`,
			});
	}
	const unrunnable = (label: string, problem: string) =>
		add(hard, {
			kind: "unrunnable",
			subject: label,
			message: `「${label}」写不对，原样再提交也不收：${problem}`,
		});
	for (const { label, problem } of refused) unrunnable(label, problem);
	const tried = await trial(result.spec, rootTurnId);
	for (const { condition: c, ...found } of tried.conditions) {
		if ("problem" in found) unrunnable(c.label, found.problem);
		else if (found.people === 0 && isNew(c) && c.mode !== "exclude")
			add(soft, {
				kind: "unfound",
				subject: c.label,
				message: `「${c.label}」一个人都找不到，这不是条件写错。如果只是叫法没对上，用 find 核对后改正则；如果条件已准确表达 HR 的要求，照原样再提交。不要为得到结果拆开同一段经历的要求、删除限定或换成其他要求；哪一项没有人名单上会说，note 里不用说`,
			});
	}
	const whole = wholeOf(tried, refused);
	if ("problem" in whole)
		add(hard, {
			kind: "unrunnable",
			subject: null,
			message: `${together(whole.problem)}，原样再提交也不收`,
		});
	if ("overflow" in whole)
		for (const problem of tooBroad(whole.overflow)) add(soft, problem);
	const failure = unanswered(result);
	if (failure && hard.size === 0)
		add(hard, { kind: "form", subject: null, message: failure });
	return {
		result,
		hard: [...hard.values()],
		soft: [...soft.values()],
	};
}

export function agentTools({
	base,
	record,
	rootTurnId,
	said = [],
	privateTerms,
}: {
	base: readonly QueryCondition[];
	privateTerms?: readonly string[] | null;
	record: (step: TraceStep) => Promise<void>;
	rootTurnId: string;
	/** HR 在这次搜索里说过的话；其中的词可以原样出现在给 HR 看的文字里。 */
	said?: readonly string[];
}) {
	const terms = privateTerms?.length
		? new SearchTerms(privateTerms)
		: undefined;
	const spoken = [...said, ...base.map((c) => c.label)].join("\n");
	let last: {
		submitted: Submission;
		checked: Checked;
		passed: boolean;
	} | null = null;
	const answered = new Map<string, Promise<unknown>>();
	// 查询类工具同一步里并行，提交要对照上一次的内容，逐个来。
	let submitting: Promise<unknown> = Promise.resolve();
	const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
		const mine = submitting.then(work);
		submitting = mine.catch(() => {});
		return mine;
	};

	const once = <T>(key: string, look: () => Promise<T>): Promise<T> => {
		const hit = answered.get(key);
		if (hit) return hit as Promise<T>;
		const answer = look();
		answered.set(key, answer);
		answer.catch(() => answered.delete(key));
		return answer;
	};
	const tools = {
		discover: tool({
			description:
				"查询数据目录分布：省略 relation 返回各视图行数与记录流覆盖总览；指定 relation 与 column 返回有限取值列的人数分布；公司、部门、学校列配合 match 按包含匹配返回人数 people 与库内写法 values；suppressed 是另有几种取值各只有一个人、没有列出。",
			inputSchema: discoverInput,
			execute: async (input, { abortSignal }) => {
				abortSignal?.throwIfAborted();
				const names = normalizeMatch(input.match);
				const match = terms ? terms.lookup(names, "name") : names;
				if ("problem" in match) return { kind: "problem" as const, ...match };
				const discovery = await once(
					JSON.stringify([
						"discover",
						input.relation,
						input.column,
						input.stream,
						...match.toSorted(),
					]),
					() => discover({ chain: rootTurnId }, { ...input, match }),
				);
				abortSignal?.throwIfAborted();
				await record({
					at: Date.now(),
					tool: "discover",
					discovery: discoveryTrace(discovery),
				});
				return discovery;
			},
		}),
		find: tool({
			description:
				"测试不区分大小写的正则，与正式检索匹配同一份经历文字：phrases 与 people 是任职记录、岗位与能力词里的写法种数与人数，top 是其中写的人最多的写法；descriptionPeople 是简历原文里写到的人数，placePeople 是部门与公司名里写到的人数；带 problem 的一条没查成，没有人数。正式检索另外展开能力词的同义词。",
			inputSchema: z.object({
				patterns: z.array(z.string()).meta({ description: "待测试的正则列表" }),
			}),
			execute: async ({ patterns }, { abortSignal }) => {
				abortSignal?.throwIfAborted();
				const raw = normalizeMatch(patterns);
				const inputs = terms ? terms.lookup(raw, "regex") : raw;
				if ("problem" in inputs) return [inputs];
				const found = await once(
					JSON.stringify(["find", ...inputs.toSorted()]),
					() => findPhrases({ chain: rootTurnId }, inputs),
				);
				abortSignal?.throwIfAborted();
				await record({
					at: Date.now(),
					tool: "find",
					found: found.map(foundTrace),
				});
				return found;
			},
		}),
		probe: tool({
			description:
				"试跑完整条件表，返回各条件的独立命中人数、候选人数 total 与执行问题；没有 total 时名单没查出来，不是没有人：看 tooBroad 或 problem。",
			inputSchema: z.object({ conditions: submissionSchema.shape.conditions }),
			execute: async ({ conditions }, { abortSignal }) => {
				abortSignal?.throwIfAborted();
				const { drafts, refused } = await lowered(conditions, base, terms);
				abortSignal?.throwIfAborted();
				const { spec } = understood(drafts, null, base);
				// 缓存键需包含 label 与停用状态，防止改标签或启停后命中旧响应
				const key = spec.conditions.map((c) => [
					c.label,
					Boolean(c.off),
					contentKey(c),
				]);
				const tried = await once(JSON.stringify(["probe", key]), () =>
					trial(assessmentSpec(spec, terms?.values), rootTurnId),
				);
				abortSignal?.throwIfAborted();
				await record({
					at: Date.now(),
					tool: "probe",
					probe: probeTrace(tried, refused),
				});
				return probeReply(tried, refused);
			},
		}),
		[SUBMIT]: tool({
			description:
				"提交最终条件表与说明。校验通过即完成本轮理解；未通过时返回具体问题供修正。仅“一个人都找不到”或“名单出不来”且条件已准确表达用户要求时，原样重交可通过；语法、形状、用词等硬错误原样重交仍会被拒。",
			inputSchema: submissionSchema,
			execute: (submitted, { abortSignal }) =>
				inTurn(async () => {
					abortSignal?.throwIfAborted();
					const resubmitted =
						last !== null &&
						JSON.stringify(last.submitted) === JSON.stringify(submitted);
					const checked = await checkSubmission(
						submitted,
						base,
						rootTurnId,
						spoken,
						terms,
					);
					abortSignal?.throwIfAborted();
					const problems = resubmitted
						? checked.hard
						: [...checked.hard, ...checked.soft];
					last = {
						submitted,
						checked,
						passed: problems.length === 0,
					};
					if (last.passed) return { passed: true };
					await record({
						at: Date.now(),
						tool: SUBMIT,
						issues: problems.map(({ kind, subject }) => ({ kind, subject })),
					});
					return { passed: false, problems: problems.map((p) => p.message) };
				}),
		}),
	};
	return {
		base,
		terms,
		tools,
		passed: () => last?.passed ?? false,
		/** 步数耗尽时交回末次提交：找不到人也是合法的结果，照样发布；有硬错误的不发布，没理解成要如实说。 */
		answer: (): { result: Understood } | { error: string } | null => {
			if (!last) return null;
			const { hard, result } = last.checked;
			return hard.length > 0
				? { error: hard.map((problem) => problem.message).join("；") }
				: { result };
		},
	};
}

export type AgentTools = ReturnType<typeof agentTools>;
