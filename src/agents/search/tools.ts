import "@tanstack/react-start/server-only";
import { tool } from "ai";
import { z } from "zod";
import { discover } from "#/capabilities/search/discover";
import {
	type Submission,
	submissionSchema,
	type Understood,
	unanswered,
	understood,
} from "#/capabilities/search/intent";
import {
	contentKey,
	identityKey,
	type QueryCondition,
} from "#/capabilities/search/query";
import {
	type Reader,
	type RecordStep,
	type Trial,
	trial,
} from "#/capabilities/search/reading";
import { findPhrases } from "#/capabilities/search/search";
import type {
	Discovery,
	DiscoveryTrace,
	FoundTrace,
	PatternFinding,
	Probe,
	SubmitIssue,
} from "#/capabilities/search/trace";
import { internalWordsIn } from "#/kernel/internal-words";

export const SUBMIT = "submit" as const;

const LOOKUP_MAX = 12;

function lookupInputs(list: readonly string[]): string[] {
	return [...new Set(list.map((w) => w.trim()).filter(Boolean))].slice(
		0,
		LOOKUP_MAX,
	);
}

const FOUND_SHOWN = 8;

function probeReply(tried: Trial) {
	return {
		conditions: tried.conditions.map(({ condition, people, problem }) => ({
			label: condition.label,
			mode: condition.mode,
			people,
			problem,
		})),
		total: tried.total,
		candidates: tried.candidates,
		unread: tried.unconfirmed.length,
		...(tried.overflow.length > 0 && { tooBroad: tried.overflow }),
	};
}

function probeTrace(tried: Trial): Probe {
	return {
		conditions: tried.conditions.map(({ condition, people, problem }) => ({
			label: condition.label,
			mode: condition.mode,
			people: problem === null ? people : null,
		})),
		total: tried.total,
		unread: tried.unconfirmed.length,
	};
}

function foundTrace(finding: PatternFinding): FoundTrace {
	return {
		phrases: finding.phrases,
		...(finding.descriptionPeople ? { descriptionMatched: true } : {}),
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
				})),
			};
		case "problem":
			return { kind: "problem" };
	}
}

function nextOf(unread: number, room: number): string {
	if (unread === 0) return "候选人的经历都读过了";
	if (room === 0)
		return "这一轮能读的经历到上限了，其余的候选人名单上方会向 HR 说明，不用为此改条件";
	return "候选人还有经历没读，提交后会继续读；需要检验判据与召回范围时可用 read 试读";
}

type Problem = SubmitIssue & { message: string };

type Checked = { result: Understood; hard: Problem[]; soft: Problem[] };

async function checkSubmission(
	submitted: Submission,
	base: readonly QueryCondition[],
	rootTurnId: string,
): Promise<Checked> {
	const result = understood(submitted, base);
	const table = result.query.conditions;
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
	const dropped = submitted.conditions.length - table.length;
	if (dropped > 0)
		add(hard, {
			kind: "form",
			subject: null,
			message: `有 ${dropped} 条条件形状不对被丢掉了：每条要有 label、mode、from、where；exclude 只用于 experience；seek、minMonths 只写在 experience 上，seek 的 patterns 和 criterion 至少写一样`,
		});
	for (const c of table) {
		const leaked = internalWordsIn(c.label);
		if (leaked.length > 0)
			add(hard, {
				kind: "wording",
				// 避免将泄漏的内部术语写入面向用户的 trace（见 `SubmitIssue`）
				subject: null,
				message: `「${c.label}」的 label 原样显示给 HR，不要用「${leaked.join("、")}」这样的词`,
			});
		if (c.seek && !c.seek.criterion && isNew(c))
			add(hard, {
				kind: "form",
				subject: c.label,
				message: `「${c.label}」的 seek 没写 criterion：写清楚什么样的经历算、什么不算`,
			});
	}
	const tried = await trial({ conditions: table }, rootTurnId);
	for (const { condition: c, people, problem } of tried.conditions) {
		if (problem) {
			add(hard, {
				kind: "unrunnable",
				subject: c.label,
				message: `「${c.label}」写不对，原样再提交也不收：${problem}`,
			});
		} else if (people === 0 && isNew(c) && c.mode !== "exclude")
			add(soft, {
				kind: "unfound",
				subject: c.label,
				message: `「${c.label}」一个人都找不到，这不是条件写错。如果只是叫法没对上，用 find 核对后改正则；如果条件已准确表达 HR 的要求，照原样再提交。不要为得到结果拆开同一段经历的要求、删除限定或换成其他要求；哪一项没有人名单上会说，note 里不用说`,
			});
	}
	for (const label of tried.overflow)
		add(soft, {
			kind: "tooBroad",
			subject: label,
			message: `「${label}」找出的经历太多，名单出不来：写得更具体一些`,
		});
	const failure = unanswered(submitted, result);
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
	reading,
}: {
	base: readonly QueryCondition[];
	record: RecordStep;
	rootTurnId: string;
	reading: Reader;
}) {
	let last: {
		submitted: Submission;
		checked: Checked;
		passed: boolean;
	} | null = null;
	const answered = new Map<string, Promise<unknown>>();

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
				"查询数据目录分布：省略 relation 返回各视图行数与记录流覆盖总览；指定 relation 与 column 返回有限取值列的人数分布；公司、部门、学校列配合 match 按包含匹配返回库内写法。",
			inputSchema: z.object({
				relation: z
					.string()
					.optional()
					.meta({ description: "目录视图名，如 person、experience" }),
				column: z.string().optional(),
				stream: z.string().optional().meta({
					description: "查询 rating 或 status 的 value 时指定记录流名",
				}),
				match: z
					.array(z.string())
					.optional()
					.meta({ description: "按名称包含匹配的关键词列表" }),
			}),
			execute: async (input) => {
				const match = lookupInputs(input.match ?? []);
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
				"测试不区分大小写的正则，返回短语种数、短语命中人数、高频短语和简历原文命中人数。原文人数仅供参考，正式检索只补入命中段数较少的正则，并展开短语同义词。",
			inputSchema: z.object({
				patterns: z.array(z.string()).meta({ description: "待测试的正则列表" }),
			}),
			execute: async ({ patterns }) => {
				const inputs = lookupInputs(patterns);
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
				"试跑完整条件表，返回每条条件独立命中人数（people，带 seek 时含未审核候选，exclude 表示潜在排除人数）、正式名单数（total）、候选总数（candidates）、待审核经历数（unread）及语法/执行问题。未审核经历暂不计入正式名单。",
			inputSchema: z.object({ conditions: submissionSchema.shape.conditions }),
			execute: async ({ conditions }) => {
				const { query } = understood({ conditions }, base);
				// 缓存键需包含 label，防止仅修改标签时命中旧响应
				const key = query.conditions.map((c) => [c.label, contentKey(c)]);
				const tried = await once(
					JSON.stringify(["probe", reading.concluded(), key]),
					() => trial(query, rootTurnId),
				);
				await record({
					at: Date.now(),
					tool: "probe",
					probe: probeTrace(tried),
				});
				return {
					...probeReply(tried),
					todo: nextOf(
						tried.unconfirmed.length,
						reading.room(tried.unconfirmed),
					),
				};
			},
		}),
		read: tool({
			description:
				"抽检审核当前条件召回的未判定经历（按职级优先，依据各条 criterion 逐段判定是否符合），返回每条本轮审核段数（read）、符合段数（fits）与剩余待审段数（left）。审核时仅提供单条条件的 label、criterion 与单段经历。",
			inputSchema: z.object({ conditions: submissionSchema.shape.conditions }),
			execute: async ({ conditions }, { abortSignal }) => {
				const { query } = understood({ conditions }, base);
				const done = await reading.read(query, abortSignal);
				if (done.kind === "unlisted") {
					await record({ at: Date.now(), tool: "read", unlisted: true });
					return {
						...probeReply(done.tried),
						todo: "这份条件跑不出名单，没有经历可读：先把有问题的那一条改好",
					};
				}
				if (done.conditions.length === 0)
					await record({
						at: Date.now(),
						tool: "read",
						segments: 0,
						left: done.left,
					});
				return {
					conditions: done.conditions,
					left: done.left,
					todo: nextOf(done.left, done.room),
				};
			},
		}),
		[SUBMIT]: tool({
			description:
				"提交最终条件表与说明。校验通过即完成本轮理解并自动继续审核剩余候选经历；未通过时返回具体问题供修正。仅“无人匹配”或“范围过宽”且符合用户明确要求时，原样重交可通过；语法、形状、用词等硬错误原样重交仍会被拒。",
			inputSchema: submissionSchema,
			execute: async (submitted) => {
				const resubmitted =
					last !== null &&
					JSON.stringify(last.submitted) === JSON.stringify(submitted);
				const checked = await checkSubmission(submitted, base, rootTurnId);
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
			},
		}),
	};
	return {
		base,
		tools,
		passed: () => last?.passed ?? false,
		/** 步数耗尽时允许忽略软问题发布末次提交，仅硬错误拒绝。 */
		answer: (): { result: Understood } | { error: string } | null => {
			if (!last) return null;
			const { result, hard } = last.checked;
			return hard.length > 0
				? { error: hard.map((problem) => problem.message).join("；") }
				: { result };
		},
	};
}

export type AgentTools = ReturnType<typeof agentTools>;
