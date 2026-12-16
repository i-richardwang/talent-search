import { createServer } from "node:http";
import { sql } from "drizzle-orm";
import { Client } from "pg";
import type { Member, Question } from "#/capabilities/corpus/judgment";
import { phrasesOf } from "#/capabilities/corpus/route-texts";
import { compileConditions } from "#/capabilities/search/compile";
import type { QueryCondition } from "#/capabilities/search/query";
import { parseQuery } from "#/capabilities/search/query-syntax";
import type { Batch, Judge, RecordStep } from "#/capabilities/search/reading";
import type { TraceStep } from "#/capabilities/search/trace";
import type { Engagement } from "#/kernel/engagement";
import type { ProfileRange } from "#/kernel/visibility";
import { accountScope, authUser, EMBED_DIM } from "#/platform/db/schema";
import { isolatedDatabase } from "../scripts/evaluation/database";

const charDims = new Map<string, number>();
export function fakeEmbedding(text: string): number[] {
	const v = new Array<number>(EMBED_DIM).fill(0);
	for (const ch of text) {
		// 忽略非字母数字的分隔符，避免稀释相似度
		if (!/[\p{L}\p{N}]/u.test(ch)) continue;
		let dim = charDims.get(ch);
		if (dim === undefined) {
			dim = charDims.size;
			if (dim >= EMBED_DIM) throw new Error("假嵌入的字符表用满了");
			charDims.set(ch, dim);
		}
		v[dim] = (v[dim] ?? 0) + 1;
	}
	const norm = Math.hypot(...v) || 1;
	return v.map((x) => x / norm);
}

function fakeFits(criterion: string, text: string): boolean {
	const has = (list: "符合" | "不算") =>
		(new RegExp(`${list}：([^；]*)`).exec(criterion)?.[1] ?? "")
			.split("、")
			.map((word) => word.trim())
			.filter(Boolean)
			.some((word) => text.includes(word));
	return !has("不算") && has("符合");
}

let embeddingAnswer: (text: string) => number[] | Promise<number[]> =
	fakeEmbedding;

export function answerEmbedding(answer: typeof embeddingAnswer) {
	embeddingAnswer = answer;
	return () => {
		embeddingAnswer = fakeEmbedding;
	};
}

export function drafted(syntax: string) {
	const conditions = parseQuery(syntax);
	return compileConditions(conditions).conditions.map(
		({ id: _id, off: _off, seek, ...rest }, i) => {
			const asked = conditions[i];
			const words = asked?.about === "experience" ? asked.what : undefined;
			return {
				...rest,
				...(seek && {
					seek: { ...seek, criterion: `符合：${words?.join("、")}` },
				}),
			};
		},
	);
}

export function judged(
	id: string,
	patterns: readonly string[],
	criterion: string,
	over: Omit<Partial<QueryCondition>, "seek"> = {},
): QueryCondition & { seek: { patterns: string[]; criterion: string } } {
	return {
		id,
		label: id,
		mode: "must",
		from: "experience",
		seek: { patterns: [...patterns], criterion },
		where: "true",
		...over,
	};
}

function fakeIntent(text: string, base: unknown[]) {
	return { conditions: [...base, ...drafted(text)], note: null };
}

export type Read = {
	conditions?: { label: string; read: number; fits: number }[];
	left: number;
	todo?: string;
};

export const fitsAll: Judge = async (batch) =>
	batch.segments.map((segment) => segment.n);

export const fitsWhere =
	(keep: (text: string, batch: Batch) => boolean): Judge =>
	async (batch) =>
		batch.segments
			.filter((segment) => keep(segment.text, batch))
			.map((segment) => segment.n);

export type Tried = {
	conditions: { people: number | null; problem: string | null }[];
	total: number | null;
	candidates: number | null;
	unread: number;
	todo: string;
};

export type Checked = { passed: boolean; problems?: string[] };

export function table(conditions: unknown[], note: unknown = null) {
	return { conditions, note };
}

export async function agentOn(
	rootTurnId: string,
	base: readonly QueryCondition[] = [],
	judge: Judge = fitsAll,
) {
	const { agentTools } = await import("#/agents/search/tools");
	const { reader } = await import("#/capabilities/search/reading");
	const { db } = await import("#/platform/db");
	const steps: TraceStep[] = [];
	const seen: Batch[] = [];
	const record: RecordStep = async (step, persist) => {
		await persist?.(db);
		steps.push(step);
	};
	const agent = agentTools({
		rootTurnId,
		base,
		record,
		reading: reader({
			rootTurnId,
			record,
			judge: (batch, abortSignal) => {
				seen.push(batch);
				return judge(batch, abortSignal);
			},
		}),
	});
	const call = <T = unknown>(
		name: keyof typeof agent.tools,
		input: unknown,
	): Promise<T> => {
		const execute = agent.tools[name].execute as (
			input: unknown,
			options: unknown,
		) => Promise<T>;
		return execute(input, { toolCallId: "t", messages: [] });
	};
	return { ...agent, call, steps, seen };
}

function fitsIn(batch: Batch) {
	return {
		fits: batch.segments
			.filter((segment) => fakeFits(batch.criterion, segment.text))
			.map((segment) => segment.n),
	};
}

let exploring: string[] | null = null;
export function exploreAndCapture(): { bodies: string[]; stop: () => void } {
	const bodies: string[] = [];
	exploring = bodies;
	return {
		bodies,
		stop: () => {
			exploring = null;
		},
	};
}

// 与 src/agents/search/understand.ts 中查询理解提示词前缀保持一致
const SENTENCE_PREFIX = "这句话：";
const BASE_PREFIX = "当前的条件表：";

function baseIn(prompt: string): unknown[] {
	const line = prompt
		.split("\n")
		.find((l) => l.startsWith(BASE_PREFIX))
		?.slice(BASE_PREFIX.length);
	return line ? (JSON.parse(line) as unknown[]) : [];
}

function promptOf(question: Question): string {
	const line = (one: Member) => `${one.word}（${one.people} 人）`;
	return `要判的词：${line(question)}\n参考词：\n${question.near.map(line).join("\n")}`;
}

export function askedWord(prompt: string): string {
	return /^要判的词：(.+)（\d+ 人）$/m.exec(prompt)?.[1] ?? "";
}

let chatAnswer:
	| ((
			system: string,
			prompt: string,
			request: Record<string, unknown>,
	  ) => unknown)
	| null = null;

export function answerChat(
	fn: (
		system: string,
		prompt: string,
		request: Record<string, unknown>,
	) => unknown,
): () => void {
	chatAnswer = fn;
	return () => {
		chatAnswer = null;
	};
}

type CorpusStep = (
	replies: Record<string, unknown>[],
	kind: "extract" | "align" | "review",
) => string | [string, unknown][] | undefined;
let corpusStep: CorpusStep | undefined;

export function answerCorpusStep(step: CorpusStep) {
	corpusStep = step;
	return () => {
		corpusStep = undefined;
	};
}

export type CopilotTurn = {
	tools: string[];
	system: string;
	users: string[];
	assistants: string[];
	replies: unknown[];
};
type CopilotAnswer = string | [string, unknown][];
type CopilotStep = (
	turn: CopilotTurn,
) => CopilotAnswer | Promise<CopilotAnswer>;
let copilotStep: CopilotStep | undefined;

/** 站内整理助手的假对话：按已收到的回执逐步给出调用或最终回复。 */
export function answerCopilotStep(step: CopilotStep) {
	copilotStep = step;
	return () => {
		copilotStep = undefined;
	};
}

type ScoreAnswer = (segments: Batch["segments"]) => unknown;
let scoreAnswer: ScoreAnswer | null = null;
export async function answeringScores<T>(
	answer: ScoreAnswer,
	run: () => Promise<T>,
) {
	scoreAnswer = answer;
	try {
		return await run();
	} finally {
		scoreAnswer = null;
	}
}

let intentBroken = false;
let strayBraces = false;
type IntentAnswer = (text: string, base: unknown[]) => unknown;
let intentAnswer: IntentAnswer | null = null;

export async function answering<T>(
	answer: IntentAnswer,
	fn: () => Promise<T>,
): Promise<T> {
	intentAnswer = answer;
	try {
		return await fn();
	} finally {
		intentAnswer = null;
	}
}

// 模拟真实端点偶尔在 submit 工具参数末尾附加多余 }} 的异常输出
export function bracesAfterSubmit(): () => void {
	strayBraces = true;
	return () => {
		strayBraces = false;
	};
}

// 持续返回 500 直到调用返回的恢复函数（单次失败会被客户端自动重试吞掉）
export function breakUnderstanding(): () => void {
	intentBroken = true;
	return () => {
		intentBroken = false;
	};
}

let resumeAnswer: unknown;
let resumeImageFirst = false;
let resumeTrace = { tools: [] as string[], images: [] as string[] };
export function answerResume(value: unknown, imageFirst = false) {
	resumeAnswer = value;
	resumeImageFirst = imageFirst;
	resumeTrace = { tools: [], images: [] };
	return resumeTrace;
}
function startModelServer() {
	const server = createServer((req, res) => {
		if (
			req.method !== "POST" ||
			!["/embeddings", "/chat/completions"].includes(req.url ?? "")
		) {
			res.writeHead(404).end();
			return;
		}
		let body = "";
		req.on("data", (chunk) => {
			body += chunk;
		});
		req.on("end", async () => {
			const json = (payload: unknown) =>
				res
					.writeHead(200, { "content-type": "application/json" })
					.end(JSON.stringify(payload));
			if (req.url === "/chat/completions") {
				if (intentBroken) {
					res.writeHead(500).end("假模型按要求失败");
					return;
				}
				const request = JSON.parse(body) as {
					messages: {
						role: string;
						content: string | null;
						tool_calls?: { function: { name: string } }[];
					}[];
					tool_choice?: { function?: { name?: string } } | string;
					tools?: { function: { name: string } }[];
					stream?: boolean;
				};
				const { messages } = request;
				const users = messages
					.filter((m) => m.role === "user")
					.map((m) => m.content ?? "");
				const chunk = (delta: Record<string, unknown>, finish: string | null) =>
					`data: ${JSON.stringify({
						id: "fake",
						object: "chat.completion.chunk",
						created: 0,
						model: "fake",
						choices: [{ index: 0, delta, finish_reason: finish }],
					})}\n\n`;
				// 流式请求按 OpenAI 兼容格式分片：正文拆成两段，工具调用逐个给出
				const streamed = (message: Record<string, unknown>, finish: string) => {
					const content =
						typeof message.content === "string" ? message.content : "";
					const half = Math.ceil(content.length / 2);
					const calls = (message.tool_calls ?? []) as {
						id: string;
						type: string;
						function: { name: string; arguments: string };
					}[];
					res
						.writeHead(200, { "content-type": "text/event-stream" })
						.end(
							[
								chunk({ role: "assistant", content: "" }, null),
								...[content.slice(0, half), content.slice(half)]
									.filter(Boolean)
									.map((text) => chunk({ content: text }, null)),
								...calls.map((call, index) =>
									chunk({ tool_calls: [{ index, ...call }] }, null),
								),
								chunk({}, finish),
								"data: [DONE]\n\n",
							].join(""),
						);
				};
				const reply = (message: Record<string, unknown>, finish: string) =>
					request.stream
						? streamed(message, finish)
						: json({
								id: "fake",
								object: "chat.completion",
								created: 0,
								model: "fake",
								choices: [{ index: 0, message, finish_reason: finish }],
								usage: {
									prompt_tokens: 0,
									completion_tokens: 0,
									total_tokens: 0,
								},
							});
				const calls = (list: [name: string, input: unknown][]) =>
					reply(
						{
							role: "assistant",
							content: null,
							tool_calls: list.map(([name, input], n) => ({
								id: `call-${messages.length}-${n}`,
								type: "function",
								function: {
									name,
									arguments:
										JSON.stringify(input) +
										(strayBraces && name === "submit" ? "}}" : ""),
								},
							})),
						},
						"tool_calls",
					);
				if (
					request.tools?.some((t) => t.function.name === "draft") &&
					chatAnswer
				) {
					const answer = await chatAnswer(
						messages.find((m) => m.role === "system")?.content ?? "",
						users.at(-1) ?? "",
						request,
					);
					calls([["draft", answer]]);
					return;
				}
				if (request.tools?.some((t) => t.function.name === "read_page_text")) {
					const replies = messages.filter((m) => m.role === "tool");
					const previous = messages.flatMap(
						(m) => m.tool_calls?.map((t) => t.function.name) ?? [],
					);
					const lastTool = previous.at(-1);
					const imageParts = messages.flatMap((m) =>
						m.role === "user" && Array.isArray(m.content)
							? m.content
									.filter((p) => p.type === "image_url")
									.map((p) => p.image_url.url as string)
							: [],
					);
					if (
						messages.some(
							(m) =>
								m.role === "tool" &&
								JSON.stringify(m.content).includes("base64,"),
						) ||
						(previous.includes("view_page_image") && !imageParts.length)
					) {
						res.writeHead(400).end("缺少标准 user 图片消息");
						return;
					}
					let next: string, input: unknown;
					if (!previous.length) {
						next = resumeImageFirst ? "view_page_image" : "read_page_text";
						input = { page: 1 };
					} else if (
						lastTool === "submit_resume" &&
						JSON.parse(replies.at(-1)?.content ?? "{}").error === "请先读完各页"
					) {
						next = "read_page_text";
						input = { page: 2 };
					} else if (
						lastTool === "read_page_text" &&
						JSON.parse(replies.at(-1)?.content ?? "{}").text === ""
					) {
						next = "view_page_image";
						input = { page: 1 };
					} else {
						next = "submit_resume";
						input = {
							resume: lastTool === "submit_resume" ? resumeAnswer : { name: 7 },
						};
					}
					resumeTrace.tools.push(next);
					if (imageParts.length) resumeTrace.images = imageParts;
					return calls([[next, input]]);
				}
				if (
					request.tools?.some((t) => t.function.name === "propose_operations")
				) {
					if (!copilotStep) {
						res.writeHead(400).end("假整理助手没有设置回答");
						return;
					}
					const step = await copilotStep({
						tools: request.tools.map((t) => t.function.name),
						system: messages.find((m) => m.role === "system")?.content ?? "",
						users,
						assistants: messages
							.filter((m) => m.role === "assistant" && m.content)
							.map((m) => m.content ?? ""),
						replies: messages
							.filter((m) => m.role === "tool")
							.map((m) => JSON.parse(m.content ?? "null")),
					});
					if (typeof step === "string")
						reply({ role: "assistant", content: step }, "stop");
					else calls(step);
					return;
				}
				const deriveAgent = request.tools?.some(
					(t) => t.function.name === "derive_list",
				);
				const reviewAgent = request.tools?.some(
					(t) => t.function.name === "review_list",
				);
				if (deriveAgent || reviewAgent) {
					const kind = reviewAgent
						? "review"
						: users.at(-1)?.includes("align")
							? "align"
							: "extract";
					const replies = messages
						.filter((m) => m.role === "tool")
						.map((m) => JSON.parse(m.content ?? "null"));
					const step = corpusStep?.(replies, kind);
					if (step !== undefined) {
						if (typeof step === "string")
							reply({ role: "assistant", content: step }, "stop");
						else calls(step);
						return;
					}
					if (!replies.length) {
						calls([
							[
								reviewAgent ? "review_list" : "derive_list",
								reviewAgent ? {} : { kind },
							],
						]);
						return;
					}
					const batch = replies[0];
					if (!chatAnswer) {
						res.writeHead(400).end("假处理员没有设置回答");
						return;
					}
					if (reviewAgent) {
						const decisions: [string, unknown][] = [];
						const retry = new Set(replies.slice(1).map((r) => r.retry));
						for (const word of batch.words.filter(
							(w: { id: number }) => replies.length === 1 || retry.has(w.id),
						))
							decisions.push([
								"review_submit",
								{
									id: word.id,
									guideIdentity: word.guideIdentity,
									judge: "builtin",
									judgment: await chatAnswer(
										batch.guide.text,
										promptOf(word),
										request,
									),
								},
							]);
						calls(decisions);
					} else {
						const { promptInput } = await import(
							"#/capabilities/corpus/extract"
						);
						const results = [];
						if (replies.length > 1) {
							for (const item of replies.at(-1).results)
								if (item.status === "invalid")
									results.push({ id: item.id, unable: true });
						} else {
							for (const input of batch.inputs)
								results.push({
									id: input.id,
									result: await chatAnswer(
										batch.instructions,
										promptInput(input),
										request,
									),
								});
						}
						calls([
							["derive_submit", { kind, standard: batch.standard, results }],
						]);
					}
					return;
				}
				if (
					request.tools?.length === 1 &&
					request.tools[0]?.function.name === "judge"
				) {
					exploring?.push(body);
					calls([["judge", fitsIn(JSON.parse(users.at(-1) ?? "") as Batch)]]);
					return;
				}
				if (
					request.tools?.length === 1 &&
					request.tools[0]?.function.name === "score"
				) {
					exploring?.push(body);
					const { segments } = JSON.parse(users.at(-1) ?? "") as Batch;
					calls([
						[
							"score",
							scoreAnswer
								? scoreAnswer(segments)
								: { scores: segments.map(({ n }) => ({ n, score: 1 })) },
						],
					]);
					return;
				}
				const understanding = users.find((u) => u.includes(SENTENCE_PREFIX));
				if (understanding !== undefined) {
					const at = understanding.lastIndexOf(SENTENCE_PREFIX);
					const said = understanding.slice(at + SENTENCE_PREFIX.length);
					const table = (intentAnswer ?? fakeIntent)(
						said,
						baseIn(understanding),
					) as { conditions?: unknown };
					exploring?.push(body);
					const called = new Set(
						messages.flatMap((m) =>
							(m.tool_calls ?? []).map((c) => c.function.name),
						),
					);
					const conditions = table?.conditions ?? [];
					const submitOnly =
						typeof request.tool_choice === "object" &&
						request.tool_choice.function?.name === "submit";
					if (submitOnly) calls([["submit", table]]);
					else if (exploring && called.size === 0)
						calls([
							["discover", {}],
							["discover", { relation: "person", column: "education" }],
							[
								"find",
								{
									patterns: drafted(said).flatMap(
										(c) => c.seek?.patterns ?? [],
									),
								},
							],
							["probe", { conditions }],
						]);
					else if (!called.has("read")) calls([["read", { conditions }]]);
					else calls([["submit", table]]);
					return;
				}
				res.writeHead(400).end("没有匹配的工具调用");
				return;
			}
			const { input } = JSON.parse(body) as { input: string | string[] };
			const texts = Array.isArray(input) ? input : [input];
			json({
				object: "list",
				model: "fake",
				data: await Promise.all(
					texts.map(async (t, index) => ({
						object: "embedding",
						index,
						embedding: await embeddingAnswer(t),
					})),
				),
				usage: { prompt_tokens: 0, total_tokens: 0 },
			});
		});
	});
	return new Promise<{ url: string; close: () => Promise<void> }>((resolve) => {
		server.listen(0, "127.0.0.1", () => {
			const address = server.address();
			const port = typeof address === "object" && address ? address.port : 0;
			resolve({
				url: `http://127.0.0.1:${port}`,
				close: () =>
					new Promise((done) => {
						// close() 仅停止接受新连接，须在其后调用 closeAllConnections() 关闭 fetch 池的 keep-alive 连接以避免竞态
						server.close(() => done());
						server.closeAllConnections();
					}),
			});
		});
	});
}

export const OWNER = "synthetic-owner";

export const ORG = "合成集团";

export async function account(id: string, orgs: readonly string[]) {
	const { db } = await import("#/platform/db");
	await db.insert(authUser).values({
		id,
		name: id,
		email: `${id}@users.invalid`,
		username: id,
	});
	if (orgs.length > 0)
		await db
			.insert(accountScope)
			.values(orgs.map((orgPath) => ({ userId: id, orgPath })));
	return id;
}

/** 初始化临时 schema 与假模型服务；调用方须在 await setup() 之后动态 import 被测服务端模块。 */
export async function setup({ corpusWriter = false } = {}) {
	const base = process.env.DATABASE_URL;
	if (!base)
		throw new Error("DATABASE_URL 未配置，集成测试需要一个本地 Postgres 17");

	const isolated = await isolatedDatabase(base);
	process.env.DATABASE_URL = isolated.url;
	process.env.TALENT_CATALOG_SCHEMA = isolated.catalog;
	const accountClient = new Client({ connectionString: isolated.url });
	await accountClient.connect();
	try {
		await accountClient.query(
			"insert into auth_user (id,name,email,username) values ($1,'合成账号','owner@users.invalid','synthetic.owner')",
			[OWNER],
		);
		await accountClient.query(
			"insert into account_scope (user_id,org_path) values ($1,$2)",
			[OWNER, ORG],
		);
	} finally {
		await accountClient.end();
	}

	const modelServer = await startModelServer();
	process.env.EMBED_BASE_URL = modelServer.url;
	process.env.EMBED_MODEL = "fake";
	process.env.EMBED_SPACE_ID = "fake-v1";
	process.env.LLM_BASE_URL = modelServer.url;
	process.env.LLM_MODEL = "fake";
	// 清除部署方可能配置的独立端点与覆盖参数，使全部调用隔离至本地假模型
	delete process.env.TOUCH_BASE_URL;
	delete process.env.TOUCH_MODEL;
	delete process.env.TOUCH_API_KEY;
	delete process.env.TOUCH_ENABLE_THINKING;
	delete process.env.TOUCH_TIMEOUT_MS;
	for (const key of [
		"BASE_URL",
		"MODEL",
		"API_KEY",
		"ENABLE_THINKING",
		"TIMEOUT_MS",
	])
		delete process.env[`COPILOT_${key}`];
	process.env.RESUME_BASE_URL = modelServer.url;
	process.env.RESUME_MODEL = "fake-resume";
	delete process.env.RESUME_API_KEY;
	process.env.EXTRACT_BASE_URL = modelServer.url;
	process.env.EXTRACT_MODEL = "fake";
	delete process.env.ALIGN_MODEL;
	delete process.env.ALIGN_BASE_URL;
	delete process.env.ALIGN_API_KEY;
	process.env.REVIEW_MODEL = "review-fake";
	process.env.REVIEW_JUDGE = "model";
	delete process.env.REVIEW_TOKEN;
	process.env.TALENT_SOURCE = "csv-dir";
	process.env.TALENT_CSV_DIR = "";

	// 数据库级 advisory lock 跨 schema 共享，测试写者锁的文件须串行排队
	const writer = corpusWriter ? new Client({ connectionString: base }) : null;
	if (writer) {
		await writer.connect();
		await writer.query(
			"select pg_advisory_lock(hashtext('talent-search'), hashtext('test-writers'))",
		);
	}
	return async function teardown() {
		const { pool } = await import("#/platform/db");
		try {
			await pool.end();
		} finally {
			await writer?.end();
		}
		await modelServer.close();
		await isolated.close();
	};
}

export const violates = (constraint: string) => (error: unknown) =>
	(error as { cause?: { constraint?: string } }).cause?.constraint ===
	constraint;

type Seed = {
	personId: string;
	name: string;
	curLevel?: string;
	org?: string;
	recruitment?: string;
	education?: string;
	school?: string;
	schoolTier?: string;
	overseasEducated?: boolean;
	segments: Array<{
		kind?: "internal" | "external";
		unemployed?: boolean;
		months: number;
		endDate?: string;
		company?: string;
		department?: string;
		departmentPath?: string;
		title?: string;
		seqL1?: string;
		seqL2?: string;
		seqInferredL1?: string;
		seqInferredL2?: string;
		description?: string;
		companyTag?: string;
		/** 传入（含空对象）表示已抽取，仅写入所列技能；省略表示未抽取，按 description 原文生成说法。 */
		extracted?: {
			skills?: (string | { text: string; engagement: Engagement })[];
		};
	}>;
};

type StreamSeed = {
	stream: string;
	kind: "rating" | "status";
	label: string;
	period?: string;
	scale?: readonly string[];
	records: {
		personId: string;
		value: string;
		periodStart: string;
		periodEnd?: string;
	}[];
};

/** industries 须预先包含上级行业。 */
type CompanySeed = {
	name: string;
	group?: string;
	industries?: string[];
	mainIndustries?: string[];
	circles?: string[];
	aliases?: string[];
};

export async function seedCompanies(
	tree: Record<string, string | null>,
	companies: CompanySeed[],
) {
	const { db } = await import("#/platform/db");
	const { industry, company, companyAlias } = await import(
		"#/platform/db/schema"
	);
	// 按拓扑深度先插父行业以满足自引用外键约束
	const names = Object.keys(tree);
	const depth = (name: string): number =>
		tree[name] ? depth(tree[name]) + 1 : 0;
	for (const name of names.sort((a, b) => depth(a) - depth(b)))
		await db.insert(industry).values({ name, parent: tree[name] });
	await db.insert(company).values(
		companies.map((c) => ({
			name: c.name,
			groupName: c.group ?? c.name,
			industries: c.industries ?? [],
			mainIndustries: c.mainIndustries ?? [],
			circles: c.circles ?? [],
		})),
	);
	await db.insert(companyAlias).values(
		companies.flatMap((c) =>
			(c.aliases ?? [c.name]).map((rawName) => ({
				rawName,
				company: c.name,
			})),
		),
	);
}

export async function seedStream(s: StreamSeed) {
	const { db } = await import("#/platform/db");
	const { recordStream, scale, employeeRecord } = await import(
		"#/platform/db/schema"
	);
	await db.insert(recordStream).values({
		stream: s.stream,
		kind: s.kind,
		label: s.label,
		period: s.period ?? "",
	});
	if (s.scale?.length)
		await db
			.insert(scale)
			.values(
				s.scale.map((value, rank) => ({ stream: s.stream, value, rank })),
			);
	if (s.records.length > 0)
		await db
			.insert(employeeRecord)
			.values(s.records.map((r) => ({ ...r, stream: s.stream })));
}

/** 写入测试数据并执行 ANALYZE，避免新建临时表缺少统计信息导致 RLS 子查询选出劣化计划。 */
export async function seed(rows: Seed[]) {
	await insertSeed(rows);
	const { db } = await import("#/platform/db");
	await db.execute(
		sql`analyze person,employment,profile_source,profile_experience, experience, experience_phrase, phrase, scale`,
	);
}

async function insertSeed(rows: Seed[]) {
	const { db } = await import("#/platform/db");
	const {
		person,
		employment,
		profileSource,
		experience: exp,
		phrase: ph,
		experiencePhrase: ep,
		scale: sc,
		ORDINAL_STREAM,
	} = await import("#/platform/db/schema");
	const { EDUCATION_LADDER } = await import("#/kernel/education");
	const rankOf = (level: string) => Number(level.replace(/\D/g, ""));
	const educationRank = (education: string) =>
		(EDUCATION_LADDER as readonly string[]).indexOf(education) + 1;
	await db.insert(person).values(
		rows.map((r) => ({
			personId: r.personId,
			name: r.name,
			educationLevel: r.education ?? "",
			educationRank: r.education ? educationRank(r.education) : null,
			school: r.school ?? "",
			schoolTier: r.schoolTier ?? "",
			overseasEducated: r.overseasEducated ?? null,
		})),
	);
	await db.insert(employment).values(
		rows.map((r) => ({
			personId: r.personId,
			empId: r.personId,
			curLevel: r.curLevel ?? "",
			curDeptPath: r.org ?? ORG,
			curLevelBand: r.curLevel ?? "",
			curLevelRank: r.curLevel ? rankOf(r.curLevel) : null,
			recruitment: r.recruitment ?? "",
		})),
	);
	await db.insert(profileSource).values(
		rows.map((r) => ({
			personId: r.personId,
			sourceKind: "hris",
		})),
	);
	const levels = new Map(
		rows.flatMap((r) => (r.curLevel ? [[r.curLevel, rankOf(r.curLevel)]] : [])),
	);
	await db
		.insert(sc)
		.values([
			...[...levels].map(([value, rank]) => ({
				stream: ORDINAL_STREAM.level,
				value,
				rank,
			})),
			...EDUCATION_LADDER.map((value, index) => ({
				stream: ORDINAL_STREAM.education,
				value,
				rank: index + 1,
			})),
		])
		.onConflictDoNothing();
	let day = 1;
	if (rows.every((row) => row.segments.length === 0)) return;
	const inserted = await db
		.insert(exp)
		.values(
			rows.flatMap((r) =>
				r.segments.map((s) => {
					// 构造互不冲突的起始日（检索打分仅依赖 months 与 endDate）
					const start = `20${String(10 + (day++ % 80)).padStart(2, "0")}-01-01`;
					return {
						personId: r.personId,
						kind: s.kind ?? "internal",
						unemployed: s.unemployed ?? false,
						startDate: start,
						endDate: s.endDate ?? null,
						company: s.company ?? "",
						department: s.department ?? "",
						departmentPath: s.departmentPath ?? "",
						title: s.title ?? "",
						seqL1: s.seqL1 ?? "",
						seqL2: s.seqL2 ?? "",
						seqInferredL1: s.seqInferredL1 ?? "",
						seqInferredL2: s.seqInferredL2 ?? "",
						description: s.description ?? "",
						months: s.months,
						companyMeta: s.companyTag
							? {
									company_tag: s.companyTag,
									nature: "",
								}
							: null,
					};
				}),
			),
		)
		.returning();
	await db.execute(sql`insert into profile_experience(profile_id,person_id,experience_id)
			select f.id,e.person_id,e.id from experience e join profile_source f using(person_id)
			where f.source_kind='hris' and e.id=any(${sql.param(inserted.map((e) => e.id))}::int[])`);

	const specs = rows.flatMap((r) => r.segments);
	const links = inserted.flatMap((s, i) => {
		const extracted = specs[i]?.extracted;
		return phrasesOf(
			s,
			extracted
				? {
						items: (extracted.skills ?? []).map((one) =>
							typeof one === "string" ? { text: one, engagement: null } : one,
						),
					}
				: null,
		).map((p) => ({ experienceId: s.id, ...p }));
	});
	const texts = [...new Set(links.map((l) => l.text))];
	if (texts.length === 0) return;
	const phrases = await db
		.insert(ph)
		.values(texts.map((text) => ({ text })))
		.onConflictDoNothing()
		.returning({ id: ph.id, text: ph.text });
	const existing = await db.select({ id: ph.id, text: ph.text }).from(ph);
	const idOf = new Map([...phrases, ...existing].map((p) => [p.text, p.id]));
	await db.insert(ep).values(
		links.map((l) => ({
			experienceId: l.experienceId,
			route: l.route,
			phraseId: idOf.get(l.text) as number,
			engagement: l.engagement,
		})),
	);
}

/** 写入一位外部候选人：一份招聘批次资料和一段外部经历。 */
export async function addExternalCandidate({
	personId,
	name,
	range,
	addedBy,
	recruitment = "",
	company = "合成外企",
	title = "资深研发工程师",
}: {
	personId: string;
	name: string;
	range: ProfileRange;
	addedBy: string;
	recruitment?: string;
	company?: string;
	title?: string;
}) {
	const { pool } = await import("#/platform/db");
	await pool.query(
		"insert into person(person_id,name) values($1,$2) on conflict(person_id) do nothing",
		[personId, name],
	);
	const {
		rows: [profile],
	} = await pool.query<{ id: string }>(
		`insert into profile_source(person_id,source_kind,visibility,org_path,created_by,recruitment,parsed)
		 values($1,'recruiting_batch',$2,$3,$4,$5,$6) returning id`,
		[
			personId,
			range.visibility,
			range.orgPath,
			addedBy,
			recruitment,
			JSON.stringify({
				name,
				education: "本科",
				school: "合成大学",
				major: "计算机",
				graduationYear: "2020",
				schoolTier: "",
				overseas: false,
				recruitment,
				contacts: { phone: "", email: "", wechat: "" },
				experiences: [],
			}),
		],
	);
	const {
		rows: [exp],
	} = await pool.query<{ id: number }>(
		`insert into experience(person_id,kind,start_date,end_date,company,title,description,months)
		 values($1,'external','2022-01-01','2024-12-31',$2,$3,'核心系统研发',36) returning id`,
		[personId, company, title],
	);
	if (profile && exp) {
		await pool.query(
			"insert into profile_experience(profile_id,person_id,experience_id) values($1,$2,$3)",
			[profile.id, personId, exp.id],
		);
	}
}

export async function openSearch(): Promise<string> {
	const { createTurn } = await import("#/capabilities/search/turn-store");
	const { emptySpec } = await import("#/capabilities/search/spec");
	const { turnId } = await createTurn(OWNER, {
		kind: "spec",
		spec: emptySpec(),
	});
	return turnId;
}

export async function conclude(
	rootTurnId: string,
	criterion: string,
	fits: boolean,
	personIds: readonly string[],
	title?: string,
) {
	const { db } = await import("#/platform/db");
	const { saveVerdicts, segmentTexts } = await import(
		"#/capabilities/search/judged"
	);
	const { rows } = await db.execute<{ id: number }>(sql`
		select id from experience
		where person_id = any(${sql.param([...personIds])}::text[])
			and (${title ?? null}::text is null or title = ${title ?? null})`);
	const segments = await segmentTexts(
		rootTurnId,
		rows.map((row) => row.id),
	);
	if (segments.size !== rows.length || rows.length === 0)
		throw new Error(`没有找到要存结论的经历：${personIds.join("、")}`);
	await saveVerdicts(
		rootTurnId,
		[...segments.values()].map(({ content }) => ({
			criterion,
			content,
			fits,
		})),
		db,
	);
}
