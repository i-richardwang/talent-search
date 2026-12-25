import { constants } from "node:fs";
import { access, stat } from "node:fs/promises";
import { dirname } from "node:path";
import { parseArgs } from "node:util";
import { Client } from "pg";
import { type ModelFacts, probeModel } from "#/agents/probe";
import { deriveMode, deriveToken } from "#/capabilities/corpus/derive-standard";
import { reviewJudge, reviewToken } from "#/capabilities/corpus/review-judge";
import { canWriteWorkspace, deploymentAbilitiesOf } from "#/kernel/auth";
import {
	type DeploymentConfig,
	deploymentSummary,
	ModuleConfigError,
	type ModuleSet,
	moduleName,
	resolveDeployment,
} from "#/kernel/modules";
import { THINKING_PARAMS } from "#/platform/ai/endpoint";
import { probePiiGuard } from "#/platform/ai/pii-guard";
import {
	borrowedTier,
	type Endpoint,
	MODEL_PROFILES,
	type ModelProfile,
	profileConfigured,
	profileModel,
	resolveEndpoint,
	verificationConcurrency,
} from "#/platform/ai/router";
import { authOrigin, authSecret } from "#/platform/auth/auth-settings";
import { catalogSchema } from "#/platform/db/catalog-schema";
import {
	checkSchemaReady,
	LEGACY_SPECS_MESSAGE,
	mismatchedMigrationsMessage,
	pendingMigrationsMessage,
	QUERY_ROLE,
	READER_ROLE,
	unprotectedTablesMessage,
} from "#/platform/db/migrations";
import { staleModuleViewsMessage } from "#/platform/db/module-views";
import { filesDir } from "#/platform/storage/files";

type Env = NodeJS.ProcessEnv;

export type Level = "ok" | "info" | "warn" | "fail";
export type Check = { level: Level; label: string; detail: string };
export type Section = { title: string; checks: Check[] };

const LEVEL_LABEL: Record<Level, string> = {
	ok: "通过",
	info: "说明",
	warn: "提醒",
	fail: "错误",
};

const MIN_POSTGRES = 17;
const ROLES = {
	[READER_ROLE]: "页面与 AI 读取",
	[QUERY_ROLE]: "AI 筛选条件",
} as const;
type RoleName = keyof typeof ROLES;

export type RoleFacts = {
	name: RoleName;
	exists: boolean;
	settable: boolean;
	admin: boolean;
};

export type DatabaseFacts = {
	version: number;
	label: string;
	user: string;
	schema: string | null;
	person: boolean;
	catalog: boolean;
	superuser: boolean;
	createRole: boolean;
	/** 版本过低时不查角色：SET 权限判断要 PostgreSQL 16 起才有。 */
	roles: RoleFacts[];
	/** 还没执行的迁移版本。 */
	pending: string[];
	/** 已执行但与代码里的文件内容不一致的迁移版本。 */
	mismatched: string[];
	/** 缺少 talent.modules 门控的视图名（schema.view）。 */
	staleViews: string[];
	/** 行级安全没开、读取策略缺失或没有条件的表（表.策略）。 */
	unprotected: string[];
	/** 搜索记录里还有没换成判断树的旧条件。 */
	legacySpecs: boolean;
};

export type FilesFacts = {
	kind: "dir" | "file" | "missing";
	/** 目录存在时指它本身，不存在时指最近一级已有的上级目录。 */
	base: string;
	writable: boolean;
};

export type Probes = {
	database(url: string, catalog: string): Promise<DatabaseFacts>;
	files(dir: string): Promise<FilesFacts>;
	pii(env: Env): Promise<boolean>;
	/** 会真的调用模型并花费用量：只在 --probe-ai 时给出，不给就不测。 */
	model?(profile: ModelProfile): Promise<ModelFacts>;
};

const check = (level: Level, label: string, detail: string): Check => ({
	level,
	label,
	detail,
});

const value = (env: Env, key: string) => env[key]?.trim() || undefined;

/** 配置写错会在解析时抛错：记成这一项的错误，其余各项照查。 */
function attempt(label: string, run: () => Check): Check {
	try {
		return run();
	} catch (error) {
		return check("fail", label, messageOf(error));
	}
}

function configuredKeys(env: Env, prefix: string) {
	return Object.keys(env)
		.filter((key) => key.startsWith(prefix) && value(env, key))
		.sort();
}

function deploymentChecks(env: Env): {
	config: DeploymentConfig | null;
	checks: Check[];
} {
	try {
		const config = resolveDeployment(env);
		return {
			config,
			checks: deploymentSummary(config).map(([label, detail], index) =>
				check(index === 0 ? "ok" : "info", label, detail),
			),
		};
	} catch (error) {
		if (!(error instanceof ModuleConfigError)) throw error;
		return { config: null, checks: [check("fail", "装配", error.message)] };
	}
}

function databaseUrl(env: Env): { url: URL | null; check: Check } {
	const raw = value(env, "DATABASE_URL");
	if (!raw)
		return {
			url: null,
			check: check("fail", "数据库地址", "DATABASE_URL 未配置"),
		};
	const url = URL.parse(raw);
	if (!url || !["postgres:", "postgresql:"].includes(url.protocol))
		return {
			url: null,
			check: check(
				"fail",
				"数据库地址",
				"DATABASE_URL 不是 postgres:// 或 postgresql:// 开头的连接串",
			),
		};
	const where = `${url.protocol}//${url.host}${url.pathname}`;
	return { url, check: check("ok", "数据库地址", where) };
}

const LOOPBACK = /^(?:localhost|127(?:\.\d{1,3}){3}|\[::1\])$/;

function authChecks(env: Env): Check[] {
	const checks: Check[] = [];
	try {
		authSecret(env);
		checks.push(check("ok", "会话密钥", "BETTER_AUTH_SECRET 已配置"));
	} catch (error) {
		checks.push(check("fail", "会话密钥", messageOf(error)));
	}
	try {
		const origin = authOrigin(env);
		checks.push(
			origin.protocol === "http:" && !LOOPBACK.test(origin.hostname)
				? check(
						"warn",
						"访问地址",
						`${origin.origin} 不是本机地址，对外部署请改用 https`,
					)
				: check("ok", "访问地址", origin.origin),
		);
	} catch (error) {
		checks.push(check("fail", "访问地址", messageOf(error)));
	}
	return checks;
}

function roleCheck(facts: DatabaseFacts, role: RoleFacts): Check {
	const label = `${role.name}（${ROLES[role.name]}）`;
	const { user } = facts;
	// 应用运行时不建角色也不授权；角色已就绪时，运行账号有没有建角色权限都无所谓。
	if (role.exists && role.settable) return check("ok", label, "已就绪");
	if (role.exists)
		return check(
			"fail",
			label,
			facts.superuser || role.admin
				? `已存在但没有授权给 ${user}，请运行 bun run db:migrate`
				: `已存在但没有授权给 ${user}，请由管理员执行 grant ${role.name} to ${user}`,
		);
	return check(
		"fail",
		label,
		facts.superuser || facts.createRole
			? "不存在，请运行 bun run db:migrate"
			: `不存在，且 ${user} 不能建角色：请换有建角色权限的账号运行 bun run db:migrate，或由管理员建好 ${role.name} 并授权给 ${user}`,
	);
}

function migrationCheck(facts: DatabaseFacts): Check {
	if (facts.pending.length > 0)
		return check("fail", "迁移", pendingMigrationsMessage(facts.pending));
	if (facts.mismatched.length > 0)
		return check("fail", "迁移", mismatchedMigrationsMessage(facts.mismatched));
	if (facts.legacySpecs) return check("fail", "迁移", LEGACY_SPECS_MESSAGE);
	return check("ok", "迁移", "全部迁移已执行");
}

export function diagnoseDatabase(facts: DatabaseFacts | Error): Check[] {
	if (facts instanceof Error) return [check("fail", "连接", facts.message)];
	if (facts.version < MIN_POSTGRES * 10_000)
		return [
			check(
				"fail",
				"版本",
				`PostgreSQL ${facts.label}，需要 ${MIN_POSTGRES} 或更高`,
			),
		];
	const tables = !facts.schema
		? check("fail", "表结构", "连接没有默认 schema，请检查 search_path")
		: !facts.person
			? check(
					"fail",
					"表结构",
					`${facts.schema} 里还没有建表，请先运行 bun run db:migrate`,
				)
			: !facts.catalog
				? check(
						"fail",
						"表结构",
						"缺少检索目录视图，请先运行 bun run db:migrate",
					)
				: check("ok", "表结构", `已建在 ${facts.schema}`);
	const built = Boolean(facts.schema && facts.person);
	// 迁移没跑完时视图与策略自然对不上，只报迁移这一条。
	const views =
		built && facts.catalog && facts.pending.length === 0
			? [
					facts.staleViews.length > 0
						? check(
								"fail",
								"模块视图",
								staleModuleViewsMessage(facts.staleViews),
							)
						: check("ok", "模块视图", "已包含按模块装配门控"),
					facts.unprotected.length > 0
						? check(
								"fail",
								"行级安全",
								unprotectedTablesMessage(facts.unprotected),
							)
						: check("ok", "行级安全", "读取策略齐全"),
				]
			: [];
	return [
		check("ok", "版本", `PostgreSQL ${facts.label}`),
		tables,
		...(built ? [migrationCheck(facts)] : []),
		...views,
		...facts.roles.map((role) => roleCheck(facts, role)),
	];
}

export function diagnoseFiles(dir: string, facts: FilesFacts): Check {
	const label = "原件目录";
	if (facts.kind === "file")
		return check("fail", label, `${dir} 是文件，不是目录`);
	if (facts.kind === "dir")
		return facts.writable
			? check("ok", label, `${dir}（可写）`)
			: check("fail", label, `${dir} 不可写，上传的 PDF 原件存不进去`);
	return facts.writable
		? check("ok", label, `${dir} 还不存在，首次上传时自动创建`)
		: check("fail", label, `${dir} 不存在，且 ${facts.base} 不可写，无法创建`);
}

/** 即使在本地遮蔽了身份，业务内容仍然敏感。 */
function workspaceEndpoint(env: Env) {
	const model = `已配置，模型 ${profileModel("copilot", env)}`;
	const borrowed = borrowedTier(env);
	return borrowed
		? `${model}（复用 ${borrowed}_* 端点，生产环境请指向合规可信端点）`
		: model;
}

/** 对齐没有单独配置模型时与抽取相同，只报一个。 */
function deriveModels(env: Env): string {
	const extract = profileModel("extract", env);
	const align = profileModel("align", env);
	return align === extract ? extract : `${extract}，对齐用 ${align}`;
}

function engineChecks(env: Env): Check[] {
	return [
		attempt("AI 搜索", () =>
			profileConfigured("understanding", env)
				? check(
						"ok",
						"AI 搜索",
						`已配置，模型 ${value(env, "LLM_MODEL")}，核验单次请求超时 ${resolveEndpoint("assess", env).timeoutMs} 毫秒，每次核验最多并发 ${verificationConcurrency(env).pass} 次请求，整个进程最多 ${verificationConcurrency(env).requests} 次`,
					)
				: check(
						"warn",
						"AI 搜索",
						"未配置 LLM_BASE_URL 与 LLM_MODEL，只开放关键词搜索",
					),
		),
		attempt("经历解析", () => {
			const mode = deriveMode(env);
			if (mode === "model")
				return check(
					"ok",
					"经历解析",
					`AI 抽取能力并对齐岗位序列，模型 ${deriveModels(env)}`,
				);
			if (mode === "text")
				return check(
					"warn",
					"经历解析",
					"未配置 EXTRACT_BASE_URL 与 EXTRACT_MODEL，只按经历原文检索，不抽取能力",
				);
			return deriveToken(env)
				? check("ok", "经历解析", "由外部服务经 /api/derive 解析")
				: check(
						"fail",
						"经历解析",
						"DERIVE_MODE=external 需要 DERIVE_TOKEN，且不能与 REVIEW_TOKEN 相同",
					);
		}),
		attempt("技能词典整理", () => {
			const judge = reviewJudge(env);
			if (judge === "model")
				return check(
					"ok",
					"技能词典整理",
					`AI 整理，模型 ${profileModel("review", env)}`,
				);
			if (judge === "off")
				return check(
					"info",
					"技能词典整理",
					value(env, "REVIEW_JUDGE") === "off"
						? "已按 REVIEW_JUDGE=off 关闭"
						: "未配置抽取端点与整理模型，不运行",
				);
			return reviewToken(env)
				? check("ok", "技能词典整理", "由外部服务经 /api/review 整理")
				: check(
						"fail",
						"技能词典整理",
						"REVIEW_JUDGE=external 需要 REVIEW_TOKEN，且不能与 DERIVE_TOKEN 相同",
					);
		}),
	];
}

async function moduleChecks(
	env: Env,
	modules: ModuleSet,
	probes: Probes,
): Promise<Check[]> {
	const checks: Check[] = [];
	if (modules.pool) {
		checks.push(
			attempt("简历解析", () =>
				profileConfigured("resume", env)
					? check(
							"ok",
							"简历解析",
							`已配置离线视觉端点，模型 ${profileModel("resume", env)}`,
						)
					: check(
							"warn",
							"简历解析",
							"未配置 RESUME_BASE_URL 与 RESUME_MODEL，上传的 PDF 简历要手工录入核对，招聘批次导入不受影响",
						),
			),
			attempt("联系纪要整理", () =>
				modules.copilot && profileConfigured("copilot", env)
					? check("ok", "联系纪要整理", "与 AI 助手共用模型端点")
					: check(
							"info",
							"联系纪要整理",
							"AI 助手没有开通，登记联系只用手动表单",
						),
			),
		);
		const dir = filesDir(env);
		checks.push(diagnoseFiles(dir, await probes.files(dir)));
	} else {
		const unused = ["RESUME_*", "TALENT_FILES_DIR"];
		const leftover = [
			...configuredKeys(env, "RESUME_"),
			...configuredKeys(env, "TALENT_FILES_DIR"),
		];
		checks.push(
			check(
				"info",
				moduleName("pool"),
				`未启用，无需配置 ${unused.join("、")}${leftover.length > 0 ? `；已配置的 ${leftover.join("、")} 不会生效` : ""}`,
			),
		);
	}
	if (modules.copilot) {
		const endpoint = attempt(moduleName("copilot"), () =>
			profileConfigured("copilot", env)
				? check("ok", moduleName("copilot"), workspaceEndpoint(env))
				: check(
						"warn",
						moduleName("copilot"),
						"已启用但没有可用的模型端点，页面不显示AI 助手入口；请配置 COPILOT_* 或 LLM_*",
					),
		);
		checks.push(endpoint);
		if (endpoint.level === "ok")
			checks.push(
				(await probes.pii(env))
					? check(
							"ok",
							"本地个人信息保护",
							"AstrLink Guard 已通过校验并加载（离线 CPU）",
						)
					: check(
							"fail",
							"本地个人信息保护",
							"本地识别模型不可用，AI 助手和联系纪要整理会停止发送。请检查 TALENT_PII_DIR 并运行 bun run pii:install",
						),
			);
	} else {
		const leftover = configuredKeys(env, "COPILOT_");
		if (leftover.length > 0)
			checks.push(
				check(
					"info",
					moduleName("copilot"),
					`未启用，已配置的 ${leftover.join("、")} 不会生效`,
				),
			);
	}
	const retired = configuredKeys(env, "TOUCH_");
	if (retired.length > 0)
		checks.push(
			check(
				"warn",
				"联系纪要整理",
				`${retired.join("、")} 已不再使用：联系纪要整理改用 AI 助手的端点，请改配 COPILOT_* 并删掉这几项`,
			),
		);
	if (modules.mcp)
		checks.push(
			check(
				"info",
				moduleName("mcp"),
				canWriteWorkspace(deploymentAbilitiesOf(modules))
					? "访问令牌可签「仅查看」与「查看与维护」"
					: "没有启用寻访协作或外部人才库，访问令牌只能签「仅查看」",
			),
		);
	return checks;
}

async function databaseChecks(
	env: Env,
	url: URL | null,
	probes: Probes,
): Promise<Check[]> {
	if (url === null)
		return [check("info", "连接", "DATABASE_URL 不可用，跳过数据库检查")];
	let catalog: string;
	try {
		catalog = catalogSchema(env);
	} catch (error) {
		return [check("fail", "检索目录", messageOf(error))];
	}
	return diagnoseDatabase(
		await probes
			.database(url.href, catalog)
			.catch((error: unknown) =>
				error instanceof Error ? error : new Error(String(error)),
			),
	);
}

const PROFILE_LABEL: Record<ModelProfile, string> = {
	understanding: "搜索理解",
	assess: "经历核验",
	extract: "经历抽取",
	align: "序列对齐",
	review: "技能词典整理",
	copilot: "AI 助手",
	resume: "简历解析",
};

/** 思考开关换个写法才可能生效：点名该改哪一项配置，以及还能试哪几种。 */
function otherSpelling(env: Env, { profile, tier, thinkingParam }: Endpoint) {
	const own = `${profile.toUpperCase()}_THINKING_PARAM`;
	const key = value(env, own) ? own : `${tier}_THINKING_PARAM`;
	const others = THINKING_PARAMS.filter((param) => param !== thinkingParam);
	return `请把 ${key} 从 ${thinkingParam} 换成 ${others.join(" 或 ")} 再试`;
}

function diagnoseModel(
	env: Env,
	label: string,
	endpoint: Endpoint,
	{ latencyMs, fault, refusal, reasoningTokens, reasoned }: ModelFacts,
): Check {
	const thinking = reasoned || (reasoningTokens ?? 0) > 0;
	const thought =
		reasoningTokens !== null
			? `思考用了 ${reasoningTokens} 个 token`
			: reasoned
				? "答复里带了思考内容"
				: "端点没有回报思考用量";
	const assessing = endpoint.profile === "assess";
	const protocol = assessing && !fault ? "，流式结构化请求收到两条结果" : "";
	const spent = `模型 ${endpoint.model}，用时 ${latencyMs} 毫秒，${thought}${protocol}`;
	if (endpoint.thinking === "off" && thinking)
		return check(
			"fail",
			label,
			`已设置关闭思考但没有生效：${spent}；${otherSpelling(env, endpoint)}`,
		);
	switch (fault) {
		case null:
			return endpoint.thinking === "off" && reasoningTokens === null
				? check("warn", label, `${spent}，无法确认思考已经关闭`)
				: check("ok", label, spent);
		case "timeout":
			return check("fail", label, `${latencyMs} 毫秒内没有等到回复`);
		case "unreachable":
			return check("fail", label, `连不上 ${endpoint.tier}_BASE_URL`);
		case "rejected":
			return check(
				"fail",
				label,
				`端点拒绝了${assessing ? "流式结构化请求（stream=true、response_format=json_schema）" : "请求"}（${refusal}）${
					endpoint.thinking !== "default" &&
					/^HTTP (?:400|422)\b/.test(refusal ?? "")
						? `；如果是不认思考开关，${otherSpelling(env, endpoint)}`
						: ""
				}`,
			);
		case "truncated":
			return check(
				"warn",
				label,
				assessing
					? `${spent}，流式结构化结果被截断`
					: `${spent}，输出上限内还没有调用工具，未能确认工具调用可用`,
			);
		default:
			return check(
				"fail",
				label,
				assessing
					? `${spent}，未收到完整合规的流式结构化结果，请核对 stream=true 和 response_format=json_schema 支持`
					: `${spent}，没有按要求调用工具，需要支持 tool_choice=required 的模型`,
			);
	}
}

/** 没启用的模块与不走内置模型的后台任务不测；配置写错的已在前面逐项报过，这里测不了。 */
function probeTargets(env: Env, modules: ModuleSet | undefined): Endpoint[] {
	const deriveByModel = (() => {
		try {
			return deriveMode(env) === "model";
		} catch {
			return false;
		}
	})();
	const reviewByModel = (() => {
		try {
			return reviewJudge(env) === "model";
		} catch {
			return false;
		}
	})();
	return MODEL_PROFILES.flatMap((profile) => {
		if (profile === "copilot" && !modules?.copilot) return [];
		if (profile === "resume" && !modules?.pool) return [];
		if ((profile === "extract" || profile === "align") && !deriveByModel)
			return [];
		if (profile === "review" && !reviewByModel) return [];
		try {
			return profileConfigured(profile, env)
				? [resolveEndpoint(profile, env)]
				: [];
		} catch {
			return [];
		}
	});
}

/** 同一端点的相同设置按协议分组，工具调用不能证明流式结构化输出可用。 */
async function modelChecks(
	env: Env,
	targets: readonly Endpoint[],
	probe: NonNullable<Probes["model"]>,
): Promise<Check[]> {
	if (targets.length === 0)
		return [check("info", "实测", "没有可以测的模型端点")];
	const groups = Map.groupBy(
		targets,
		({ baseURL, apiKey, model, thinking, thinkingParam, profile }) =>
			JSON.stringify([
				baseURL,
				apiKey,
				model,
				thinking,
				thinkingParam,
				profile === "assess",
			]),
	);
	return Promise.all(
		[...groups.values()].flatMap(([endpoint, ...same]) => {
			if (!endpoint) return [];
			const label = [endpoint, ...same]
				.map(({ profile }) => PROFILE_LABEL[profile])
				.join("、");
			return probe(endpoint.profile).then(
				(facts) => diagnoseModel(env, label, endpoint, facts),
				(error) => check("fail", label, messageOf(error)),
			);
		}),
	);
}

const PROBES: Probes = {
	database: probeDatabase,
	files: probeFiles,
	pii: probePiiGuard,
};

export async function runDoctor(
	env: Env,
	probes: Probes = PROBES,
): Promise<Section[]> {
	const deployment = deploymentChecks(env);
	const database = databaseUrl(env);
	return [
		{ title: "部署装配", checks: deployment.checks },
		{ title: "基础配置", checks: [database.check, ...authChecks(env)] },
		{
			title: "数据库",
			checks: await databaseChecks(env, database.url, probes),
		},
		{ title: "模型与后台任务", checks: engineChecks(env) },
		...(deployment.config
			? [
					{
						title: "按模块",
						checks: await moduleChecks(env, deployment.config.modules, probes),
					},
				]
			: []),
		...(probes.model
			? [
					{
						title: "模型端点实测",
						checks: await modelChecks(
							env,
							probeTargets(env, deployment.config?.modules),
							probes.model,
						),
					},
				]
			: []),
	];
}

export function doctorPassed(sections: readonly Section[]): boolean {
	return sections.every((section) =>
		section.checks.every((one) => one.level !== "fail"),
	);
}

export function formatDoctorReport(sections: readonly Section[]): string {
	const all = sections.flatMap((section) => section.checks);
	const fails = all.filter((one) => one.level === "fail").length;
	const warns = all.filter((one) => one.level === "warn").length;
	const verdict =
		fails > 0
			? `有 ${fails} 项错误需要先处理${warns > 0 ? `，另有 ${warns} 项提醒` : ""}`
			: warns > 0
				? `没有错误，${warns} 项提醒可按需处理`
				: "全部通过";
	return [
		"人才搜索部署体检",
		...sections.map((section) =>
			[
				"",
				section.title,
				...section.checks.map(
					(one) => `  ${LEVEL_LABEL[one.level]}  ${one.label}：${one.detail}`,
				),
			].join("\n"),
		),
		"",
		`结论：${verdict}`,
	].join("\n");
}

function messageOf(error: unknown) {
	return error instanceof Error ? error.message : String(error);
}

export async function probeDatabase(
	url: string,
	catalog: string,
): Promise<DatabaseFacts> {
	const client = new Client({
		connectionString: url,
		connectionTimeoutMillis: 5000,
		query_timeout: 5000,
	});
	try {
		await client.connect();
		const {
			rows: [facts],
		} = await client.query<
			Omit<
				DatabaseFacts,
				| "roles"
				| "pending"
				| "mismatched"
				| "staleViews"
				| "unprotected"
				| "legacySpecs"
			>
		>(
			`select current_setting('server_version_num')::int as version,
				current_setting('server_version') as label,
				current_user as "user", current_schema() as schema,
				exists(select from pg_class c join pg_namespace n on n.oid = c.relnamespace
					where n.nspname = current_schema() and c.relname = 'person'
						and c.relkind in ('r', 'p')) as person,
				to_regnamespace($1) is not null as catalog,
				r.rolsuper as superuser, r.rolcreaterole as "createRole"
			 from pg_roles r where r.rolname = current_user`,
			[catalog],
		);
		if (!facts) throw new Error("读不到当前数据库用户");
		const unchecked = {
			pending: [],
			mismatched: [],
			staleViews: [],
			unprotected: [],
			legacySpecs: false,
		};
		if (facts.version < MIN_POSTGRES * 10_000)
			return { ...facts, roles: [], ...unchecked };
		const { rows: roles } = await client.query<RoleFacts>(
			`select r.name, s.oid is not null as exists,
				coalesce(pg_has_role(current_user, s.oid, 'SET'), false) as settable,
				coalesce(pg_has_role(current_user, s.oid, 'MEMBER WITH ADMIN OPTION'), false) as admin
			 from unnest($1::text[]) with ordinality as r(name, at)
			 left join pg_roles s on s.rolname = r.name
			 order by r.at`,
			[Object.keys(ROLES)],
		);
		if (!facts.schema) return { ...facts, roles, ...unchecked };
		const { missingRoles: _, ...report } = await checkSchemaReady(client, {
			schema: facts.schema,
			catalog,
		});
		return { ...facts, roles, ...report };
	} finally {
		await client.end();
	}
}

export async function probeFiles(dir: string): Promise<FilesFacts> {
	for (let base = dir; ; ) {
		const info = await stat(base).catch((error: NodeJS.ErrnoException) => {
			if (error.code === "ENOENT" || error.code === "ENOTDIR") return null;
			throw error;
		});
		if (info) {
			const writable =
				info.isDirectory() &&
				(await access(base, constants.W_OK).then(
					() => true,
					() => false,
				));
			if (base !== dir) return { kind: "missing", base, writable };
			return { kind: info.isDirectory() ? "dir" : "file", base, writable };
		}
		const parent = dirname(base);
		if (parent === base) return { kind: "missing", base, writable: false };
		base = parent;
	}
}

if (import.meta.main) {
	const { values } = parseArgs({
		options: { "probe-ai": { type: "boolean", default: false } },
	});
	const sections = await runDoctor(process.env, {
		...PROBES,
		...(values["probe-ai"] && { model: probeModel }),
	});
	console.log(formatDoctorReport(sections));
	process.exitCode = doctorPassed(sections) ? 0 : 1;
}
