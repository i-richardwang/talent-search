import { createServer } from "node:http";
import { sql } from "drizzle-orm";
import { Client } from "pg";
import { phrasesOf } from "#/capabilities/corpus/route-texts";
import { parseQuery } from "#/capabilities/search/query-syntax";
import type { Engagement } from "#/kernel/engagement";
import type { Resume } from "#/kernel/resume";
import { compileConditions } from "#/kernel/search/compile";
import type { QueryCondition } from "#/kernel/search/query";
import type { TraceStep } from "#/kernel/search/trace";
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

export type Tried = {
	conditions: { people: number | null; problem: string | null }[];
	total: number | null;
};

export type Checked = { passed: boolean; problems?: string[] };

export function table(conditions: unknown[], note: unknown = null) {
	return { conditions, note };
}

export async function agentOn(
	rootTurnId: string,
	base: readonly QueryCondition[] = [],
) {
	const { agentTools } = await import("#/agents/search/tools");
	const steps: TraceStep[] = [];
	const agent = agentTools({
		rootTurnId,
		base,
		record: async (step) => {
			steps.push(step);
		},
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
	return { ...agent, call, steps };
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

type DeriveTurn = {
	kind: "extract" | "align";
	/** 本次要答的经历；定向重答时带着上次不合格的 rejected。 */
	inputs: {
		id: number;
		title: string;
		company: string;
		description: string;
		rejected?: unknown;
	}[];
	/** 自我修正时交还的拒收理由。 */
	errors: string[];
};
/** 返回文字只回正文不交卷；返回数组作为 submit_derive 的 results；undefined 按 answerChat 逐条作答。 */
type CorpusStep = (turn: DeriveTurn) => string | unknown[] | undefined;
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

/** 站内 AI 助手的假对话：按已收到的回执逐步给出调用或最终回复。 */
export function answerCopilotStep(step: CopilotStep) {
	copilotStep = step;
	return () => {
		copilotStep = undefined;
	};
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
type ResumeCall = { texts: string[]; images: string[]; corrected: boolean };
let resumeTrace = { tools: [] as string[], calls: [] as ResumeCall[] };
/** 假离线模型每份（或每段）简历先交一次不合格的草稿，被打回后再交 value；trace 记下每次请求带的页面文字与图像。 */
export function answerResume(value: unknown) {
	resumeAnswer = value;
	resumeTrace = { tools: [], calls: [] };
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
				if (request.tools?.some((t) => t.function.name === "submit_resume")) {
					const pages = messages.flatMap((m) =>
						m.role === "user" && Array.isArray(m.content) ? m.content : [],
					);
					const rejected = messages.find((m) => m.role === "tool");
					if (JSON.stringify(rejected?.content ?? "").includes("base64,")) {
						res.writeHead(400).end("图片只能放在标准 user 消息里");
						return;
					}
					resumeTrace.tools.push("submit_resume");
					resumeTrace.calls.push({
						texts: pages.filter((p) => p.type === "text").map((p) => p.text),
						images: pages
							.filter((p) => p.type === "image_url")
							.map((p) => p.image_url.url as string),
						corrected: Boolean(rejected),
					});
					return calls([
						["submit_resume", rejected ? resumeAnswer : { name: 7 }],
					]);
				}
				if (
					request.tools?.some((t) => t.function.name === "propose_operations")
				) {
					if (!copilotStep) {
						res.writeHead(400).end("假AI 助手没有设置回答");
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
				const submitTool =
					request.tools?.length === 1
						? request.tools[0]?.function.name
						: undefined;
				if (submitTool === "submit_derive" || submitTool === "submit_review") {
					if (!chatAnswer && !corpusStep) {
						res.writeHead(400).end("假处理员没有设置回答");
						return;
					}
					const system =
						messages.find((m) => m.role === "system")?.content ?? "";
					const prompt = users.at(-1) ?? "";
					if (submitTool === "submit_review") {
						calls([
							[
								"submit_review",
								{ judgment: await chatAnswer?.(system, prompt, request) },
							],
						]);
						return;
					}
					const { SYSTEM, promptInput } = await import(
						"#/capabilities/corpus/extract"
					);
					const inputs = JSON.parse(
						prompt.slice(prompt.lastIndexOf("\n") + 1),
					) as DeriveTurn["inputs"];
					const step = corpusStep?.({
						kind: system === SYSTEM ? "extract" : "align",
						inputs,
						errors: messages
							.filter((m) => m.role === "tool")
							.map((m) => JSON.parse(m.content ?? "null")?.error),
					});
					if (typeof step === "string") {
						reply({ role: "assistant", content: step }, "stop");
						return;
					}
					if (step) {
						calls([["submit_derive", { results: step }]]);
						return;
					}
					const results: unknown[] = [];
					for (const input of inputs)
						results.push(
							"rejected" in input
								? { id: input.id, unable: true }
								: {
										id: input.id,
										result: await chatAnswer?.(
											system,
											promptInput(input),
											request,
										),
									},
						);
					calls([["submit_derive", { results }]]);
					return;
				}
				if (submitTool === "assess") {
					exploring?.push(body);
					const prompt = users[0] ?? "";
					const { criterion, segments } = JSON.parse(prompt) as {
						criterion: string;
						segments: { n: number; text: string }[];
					};
					const answer = chatAnswer
						? await chatAnswer(messages[0]?.content ?? "", prompt, request)
						: {
								items: segments.map(({ n, text }) =>
									fakeFits(criterion, text)
										? { n, verdict: "fit", score: 90 }
										: { n, verdict: "unfit" },
								),
							};
					calls([["assess", answer]]);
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
	delete process.env.LLM_ASSESS_TIMEOUT_MS;
	delete process.env.LLM_ASSESS_CONCURRENCY;
	delete process.env.LLM_VERIFY_CONCURRENCY;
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
		sql`analyze person,employment,profile_source, experience, experience_phrase, phrase, scale`,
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
	} = await import("#/platform/db/schema");
	const { ORDINAL_STREAM } = await import("#/kernel/search/ordinal");
	const { EDUCATION_LADDER } = await import("#/kernel/education");
	const rankOf = (level: string) => Number(level.replace(/\D/g, ""));
	const educationRank = (education: string) =>
		(EDUCATION_LADDER as readonly string[]).indexOf(education) + 1;
	await db
		.insert(person)
		.values(rows.map((r) => ({ personId: r.personId, isEmployee: true })));
	const sources = await db
		.insert(profileSource)
		.values(
			rows.map((r) => ({
				personId: r.personId,
				sourceKind: "hris" as const,
				visibility: "org" as const,
				orgPath: r.org ?? ORG,
				active: true,
				capturedDay: "2025-01-01",
				name: r.name,
				educationLevel: r.education ?? "",
				educationRank: r.education ? educationRank(r.education) : null,
				school: r.school ?? "",
				schoolTier: r.schoolTier ?? "",
				overseasEducated: r.overseasEducated ?? null,
				recruitment: r.recruitment ?? "",
			})),
		)
		.returning({ id: profileSource.id, personId: profileSource.personId });
	const sourceOf = new Map(sources.map((s) => [s.personId, s.id]));
	const sourceId = (personId: string) => sourceOf.get(personId) as string;
	await db.insert(employment).values(
		rows.map((r) => ({
			personId: r.personId,
			sourceId: sourceId(r.personId),
			empId: r.personId,
			curLevel: r.curLevel ?? "",
			curLevelBand: r.curLevel ?? "",
			curLevelRank: r.curLevel ? rankOf(r.curLevel) : null,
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
						sourceId: sourceId(r.personId),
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

/** SQL 片段：某人的人事资料编号；person 是 SQL 表达式。测试直接写经历时用它指明归属。 */
export const hrisSourceOf = (person: string) =>
	`(select id from profile_source where source_kind='hris' and person_id=${person})`;

/** 写入一位在职员工的人、人事资料与任职信息，返回人事资料编号。 */
export async function addEmployee(e: {
	personId: string;
	name: string;
	empId?: string;
	org?: string;
	dept?: string;
	title?: string;
	level?: string;
	levelRank?: number;
	recruitment?: string;
	education?: string;
	educationRank?: number;
	school?: string;
	major?: string;
	graduationYear?: number;
	schoolTier?: string;
	overseasEducated?: boolean;
}) {
	const { pool } = await import("#/platform/db");
	await pool.query(
		"insert into person(person_id,is_employee) values($1,true) on conflict(person_id) do update set is_employee=true",
		[e.personId],
	);
	const {
		rows: [source],
	} = await pool.query<{ id: string }>(
		`insert into profile_source(person_id,source_kind,visibility,org_path,active,captured_day,name,
			education_level,education_rank,school,major,graduation_year,school_tier,overseas_educated,recruitment)
		 values($1,'hris','org',$2,true,current_date,$3,$4,$5,$6,$7,$8,$9,$10,$11) returning id`,
		[
			e.personId,
			e.org ?? ORG,
			e.name,
			e.education ?? "",
			e.educationRank ?? null,
			e.school ?? "",
			e.major ?? "",
			e.graduationYear ?? null,
			e.schoolTier ?? "",
			e.overseasEducated ?? null,
			e.recruitment ?? "",
		],
	);
	if (!source) throw new Error("未写入人事资料");
	await pool.query(
		`insert into employment(person_id,source_id,emp_id,cur_dept,cur_title,cur_level,cur_level_band,cur_level_rank)
		 values($1,$2,$3,$4,$5,$6,$6,$7)`,
		[
			e.personId,
			source.id,
			e.empId ?? e.personId,
			e.dept ?? "",
			e.title ?? "",
			e.level ?? "",
			e.levelRank ?? null,
		],
	);
	return source.id;
}

/**
 * 绕过导入流程直接写一份外部资料，档案列与联系方式按正式写入口径从原文投影；返回资料编号。
 * 写进去时不生效，经历、教育与联系方式身份要由调用方执行 activateRange 建立。
 */
export async function addSource(s: {
	id?: string;
	personId: string;
	kind: "pdf_resume" | "recruiting_batch";
	range: ProfileRange;
	parsed: Resume;
	capturedAt?: string;
	createdBy?: string | null;
	fileId?: string;
	filename?: string;
}) {
	const { pool } = await import("#/platform/db");
	const { PROJECTED_COLUMNS, projected, projectedParams } = await import(
		"#/capabilities/ingestion/profile"
	);
	const {
		rows: [source],
	} = await pool.query<{ id: string }>(
		`insert into profile_source(id,person_id,source_kind,visibility,org_path,active,batch_key,resume_file_id,filename,
			created_by,captured_at,captured_day,${PROJECTED_COLUMNS})
		 select coalesce($1,gen_random_uuid()::text),$2,$3,$4,$5,false,
			case when $3='recruiting_batch' then gen_random_uuid()::text end,$6,$7,$8,
			coalesce($9::timestamptz,now()),coalesce($9::date,current_date),${projectedParams(10)}
		 returning id`,
		[
			s.id ?? null,
			s.personId,
			s.kind,
			s.range.visibility,
			s.range.orgPath,
			s.fileId ?? null,
			s.filename ?? (s.kind === "pdf_resume" ? "fixture.pdf" : null),
			s.createdBy ?? null,
			s.capturedAt ?? null,
			...projected(s.parsed),
		],
	);
	if (!source) throw new Error("未写入外部资料");
	return source.id;
}

/** 写入一位外部候选人：一份招聘批次资料和一段外部经历，返回资料编号。 */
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
		"insert into person(person_id) values($1) on conflict(person_id) do nothing",
		[personId],
	);
	const contacts = { phone: "", email: "", wechat: "" };
	const {
		rows: [profile],
	} = await pool.query<{ id: string }>(
		`insert into profile_source(person_id,source_kind,visibility,org_path,batch_key,created_by,captured_day,
			name,education_level,education_rank,school,major,graduation_year,overseas_educated,recruitment,contacts,parsed,active)
		 select $1,'recruiting_batch',$2,$3,gen_random_uuid()::text,$4,current_date,
			$5,'本科',3,'合成大学','计算机',2020,false,$6,$7,$8,
			not exists(select from profile_source o where o.person_id=$1 and o.source_kind<>'hris' and o.active
				and o.visibility=$2 and o.org_path is not distinct from $3)
		 returning id`,
		[
			personId,
			range.visibility,
			range.orgPath,
			addedBy,
			name,
			recruitment,
			contacts,
			{
				name,
				education: "本科",
				school: "合成大学",
				major: "计算机",
				graduationYear: 2020,
				schoolTier: "",
				overseas: false,
				recruitment,
				contacts,
				experiences: [],
			},
		],
	);
	if (!profile) throw new Error("未写入外部资料");
	await pool.query(
		`insert into experience(source_id,person_id,kind,start_date,end_date,company,title,description,months)
		 values($1,$2,'external','2022-01-01','2024-12-31',$3,$4,'核心系统研发',36)`,
		[profile.id, personId, company, title],
	);
	return profile.id;
}

export async function openSearch(): Promise<string> {
	const { createTurn } = await import("#/capabilities/search/turn-store");
	const { emptySpec } = await import("#/kernel/search/spec");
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
	const { saveVerdicts, readSegmentTexts } = await import(
		"#/capabilities/search/judged"
	);
	const { withCorpusSnapshot } = await import("#/platform/db/snapshot");
	const { rows } = await db.execute<{ id: number }>(sql`
		select id from experience
		where person_id = any(${sql.param([...personIds])}::text[])
			and (${title ?? null}::text is null or title = ${title ?? null})`);
	const segments = await withCorpusSnapshot({ chain: rootTurnId }, (store) =>
		readSegmentTexts(
			store,
			rows.map((row) => row.id),
		),
	);
	if (segments.size !== rows.length || rows.length === 0)
		throw new Error(`没有找到要存结论的经历：${personIds.join("、")}`);
	await saveVerdicts(
		[...segments.values()].map(({ content }) => ({
			criterion,
			content,
			verdict: fits ? "fit" : "unfit",
			score: fits ? 90 : null,
			quote: null,
			reason: null,
		})),
	);
}
