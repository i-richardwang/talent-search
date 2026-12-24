import "@tanstack/react-start/server-only";
import { tool } from "ai";
import { z } from "zod";
import {
	discover,
	discoverInput,
	normalizeMatch,
} from "#/capabilities/search/discover";
import { probe as probeQuery } from "#/capabilities/search/execute";
import { findPhrases } from "#/capabilities/search/search";
import { internalWordsIn } from "#/kernel/internal-words";
import type { Overflow } from "#/kernel/search/empty";
import {
	type Submission,
	submissionSchema,
	type Understood,
	unanswered,
	understood,
} from "#/kernel/search/intent";
import { usesHit } from "#/kernel/search/predicate";
import {
	type Claim,
	CONDITION_MAX,
	contentKey,
	type DraftCondition,
	identityKey,
	isLegacy,
	type QueryCondition,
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

function narrowing({ seek, predicate }: Claim): string {
	const tighter = "把正则换成更具体的说法，或在 where 里加别的限定";
	if (seek.patterns.length === 0)
		return "这一条没写正则，要读 where 圈出的全部经历，在 where 里用公司、行业、岗位或时间收窄范围";
	return usesHit(predicate, "route")
		? `已经限定了写在哪一处，${tighter}`
		: `先在 where 里加 h.route in ('role', 'title', 'skill') 只看任职记录、岗位与能力词，仍太多再${tighter}`;
}

/** 名单出不来时说清宽在哪里、怎么收窄；试跑与提交共用。 */
function tooBroad(overflow: Overflow | null): Problem[] {
	if (!overflow) return [];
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
		message: `「${c.label}」找出的经历太多，名单出不来，原样再提交也不收：${narrowing(c)}`,
	}));
}

const together = (problem: string) => `整份条件合起来没跑成：${problem}`;

function probeReply(tried: Trial, refused: readonly Refused[]) {
	const broad = tooBroad(tried.overflow);
	return {
		conditions: [
			...tried.conditions.map(({ condition, people, problem }) => ({
				label: condition.label,
				mode: condition.mode,
				people,
				problem,
			})),
			...refused.map((r) => ({ ...r, people: null })),
		],
		...(refused.length > 0
			? { total: null }
			: {
					total: tried.total,
					...(tried.problem && { problem: together(tried.problem) }),
					...(broad.length > 0 && { tooBroad: broad.map((b) => b.message) }),
				}),
	};
}

function probeTrace(tried: Trial, refused: readonly Refused[]): Probe {
	return {
		conditions: [
			...tried.conditions.map(({ condition, people, problem }) => ({
				label: condition.label,
				mode: condition.mode,
				people: problem === null ? people : null,
			})),
			...refused.map(({ label, mode }) => ({ label, mode, people: null })),
		],
		total: refused.length > 0 ? null : tried.total,
		...(refused.length === 0 && tried.overflow ? { tooBroad: true } : {}),
		...(refused.length === 0 && tried.problem ? { failed: true } : {}),
	};
}

function foundTrace(finding: PatternFinding): FoundTrace {
	return {
		phrases: finding.phrases,
		...(finding.problem === null ? {} : { problem: true }),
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
		if (read.ok) drafts.push(read.condition);
		else refuse(read.problem);
	}
	return { drafts, refused };
}

export async function trial(spec: SearchSpec, rootTurnId: string) {
	const result = await probeQuery(spec, rootTurnId);
	const byId = new Map(spec.conditions.map((c) => [c.id, c]));
	return {
		conditions: result.conditions.flatMap(({ id, people, problem }) => {
			const condition = byId.get(id);
			return condition && !condition.off
				? [{ condition, people, problem }]
				: [];
		}),
		total: result.total,
		overflow: result.overflow,
		problem: result.problem,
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
): Promise<Checked> {
	const { drafts, refused } = await lowered(submitted.conditions, base);
	const result = understood(drafts, submitted.note, base);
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
	for (const { condition: c, people, problem } of tried.conditions) {
		if (problem) unrunnable(c.label, problem);
		else if (people === 0 && isNew(c) && c.mode !== "exclude")
			add(soft, {
				kind: "unfound",
				subject: c.label,
				message: `「${c.label}」一个人都找不到，这不是条件写错。如果只是叫法没对上，用 find 核对后改正则；如果条件已准确表达 HR 的要求，照原样再提交。不要为得到结果拆开同一段经历的要求、删除限定或换成其他要求；哪一项没有人名单上会说，note 里不用说`,
			});
	}
	if (tried.problem)
		add(hard, {
			kind: "unrunnable",
			subject: null,
			message: `${together(tried.problem)}，原样再提交也不收`,
		});
	// 有条件没写成时试跑的不是完整的表，宽不宽等改好再说。
	// HR 本来就只说了「本科」这样的要求时没有可收窄的，原样重交就收，由名单页请他补一句。
	const wide = tried.overflow?.kind === "overflowPopulation" ? soft : hard;
	for (const problem of refused.length > 0 ? [] : tooBroad(tried.overflow))
		add(wide, problem);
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
}: {
	base: readonly QueryCondition[];
	record: (step: TraceStep) => Promise<void>;
	rootTurnId: string;
	/** HR 在这次搜索里说过的话；其中的词可以原样出现在给 HR 看的文字里。 */
	said?: readonly string[];
}) {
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
				"查询数据目录分布：省略 relation 返回各视图行数与记录流覆盖总览；指定 relation 与 column 返回有限取值列的人数分布；公司、部门、学校列配合 match 按包含匹配返回人数 people 与库内写法 values；values 只列至少两个人写过的，people 大于 0 而 values 为空表示确有人写到、只是写法各不相同。",
			inputSchema: discoverInput,
			execute: async (input) => {
				const match = normalizeMatch(input.match);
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
				"测试不区分大小写的正则，与正式检索匹配同一份经历文字：phrases 与 people 是任职记录、岗位与能力词里的写法种数与人数，top 是其中写的人最多的写法，只列至少两个人写过的，phrases 大于 0 而 top 为空表示确有人写到、只是写法各不相同；descriptionPeople 是简历原文里写到的人数，placePeople 是部门与公司名里写到的人数；problem 不为空表示这一条没查成，人数为 0 不代表没有。正式检索另外展开能力词的同义词。",
			inputSchema: z.object({
				patterns: z.array(z.string()).meta({ description: "待测试的正则列表" }),
			}),
			execute: async ({ patterns }) => {
				const inputs = normalizeMatch(patterns);
				const found = await once(
					JSON.stringify(["find", ...inputs.toSorted()]),
					() => findPhrases({ chain: rootTurnId }, inputs),
				);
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
				"试跑完整条件表，返回各条件的独立命中人数、候选人数与执行问题；带 tooBroad 时是人或经历太多、名单出不来，按里面说的收窄，不是没有人。",
			inputSchema: z.object({ conditions: submissionSchema.shape.conditions }),
			execute: async ({ conditions }) => {
				const { drafts, refused } = await lowered(conditions, base);
				const { spec } = understood(drafts, null, base);
				// 缓存键需包含 label，防止仅修改标签时命中旧响应
				const key = spec.conditions.map((c) => [c.label, contentKey(c)]);
				const tried = await once(JSON.stringify(["probe", key]), () =>
					trial(spec, rootTurnId),
				);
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
				"提交最终条件表与说明。校验通过即完成本轮理解；未通过时返回具体问题供修正。仅“无人匹配”或“符合条件的人太多”且条件已准确表达用户要求时，原样重交可通过；语法、形状、用词、经历太多等硬错误原样重交仍会被拒。",
			inputSchema: submissionSchema,
			execute: (submitted) =>
				inTurn(async () => {
					const resubmitted =
						last !== null &&
						JSON.stringify(last.submitted) === JSON.stringify(submitted);
					const checked = await checkSubmission(
						submitted,
						base,
						rootTurnId,
						spoken,
					);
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
