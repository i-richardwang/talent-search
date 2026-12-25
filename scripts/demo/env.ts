import { randomBytes } from "node:crypto";
import {
	link,
	mkdtemp,
	readFile,
	realpath,
	rm,
	writeFile,
} from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { parseEnv } from "node:util";
import { catalogOf, ownerOf } from "../evaluation/schema-name";

const DATABASE = "talent_demo";
const PROFILE = ".env.demo";
const DEMO_ORIGIN = "http://127.0.0.1:3101";
const DEFAULTS = {
	TALENT_SOURCE: "csv-dir",
	TALENT_FILES_DIR: ".talent-files-demo",
	DERIVE_SCHEDULE_ENABLED: "false",
	BETTER_AUTH_URL: DEMO_ORIGIN,
};
const MODEL_KEYS = new Set([
	"TALENT_PII_DIR",
	"LLM_BASE_URL",
	"LLM_API_KEY",
	"LLM_MODEL",
	"LLM_ASSESS_TIMEOUT_MS",
	"LLM_ASSESS_CONCURRENCY",
	"LLM_VERIFY_CONCURRENCY",
	"LLM_ENABLE_THINKING",
	"LLM_THINKING_PARAM",
	"LLM_ASSESS_TEMPERATURE",
	"LLM_TEMPERATURE",
	"LLM_TIMEOUT_MS",
	"LLM_UNDERSTAND_TIMEOUT_MS",
	"LLM_MAX_OUTPUT_TOKENS",
	"COPILOT_BASE_URL",
	"COPILOT_API_KEY",
	"COPILOT_MODEL",
	"COPILOT_ENABLE_THINKING",
	"COPILOT_THINKING_PARAM",
	"COPILOT_TEMPERATURE",
	"COPILOT_TIMEOUT_MS",
	"EXTRACT_BASE_URL",
	"EXTRACT_API_KEY",
	"EXTRACT_MODEL",
	"EXTRACT_ENABLE_THINKING",
	"EXTRACT_THINKING_PARAM",
	"EXTRACT_TEMPERATURE",
	"EXTRACT_TIMEOUT_MS",
	"ALIGN_BASE_URL",
	"ALIGN_API_KEY",
	"ALIGN_MODEL",
	"ALIGN_ENABLE_THINKING",
	"ALIGN_THINKING_PARAM",
	"ALIGN_TEMPERATURE",
	"ALIGN_TIMEOUT_MS",
	"REVIEW_MODEL",
	"REVIEW_TEMPERATURE",
	"RESUME_BASE_URL",
	"RESUME_API_KEY",
	"RESUME_MODEL",
	"RESUME_ENABLE_THINKING",
	"RESUME_THINKING_PARAM",
	"RESUME_TEMPERATURE",
	"RESUME_TIMEOUT_MS",
]);
const TRANSPORT_KEY =
	/^(?:HTTPS?_PROXY|ALL_PROXY|NO_PROXY|SSL_CERT_FILE|SSL_CERT_DIR|NODE_EXTRA_CA_CERTS|CHROME_PATH)$/i;
const SYSTEM_KEY =
	/^(?:PATH|HOME|USER|USERPROFILE|USERNAME|HOMEDRIVE|HOMEPATH|SystemRoot|SystemDrive|WINDIR|ComSpec|PATHEXT|TEMP|TMP|TMPDIR|ProgramFiles(?:\(x86\))?|APPDATA|LOCALAPPDATA|XDG_(?:CONFIG|CACHE|DATA)_HOME|XDG_RUNTIME_DIR|LANG|LC_[A-Z_]+|TZ|TERM)$/i;
const PROFILE_KEYS = new Set([
	...Object.keys(DEFAULTS),
	...MODEL_KEYS,
	"DATABASE_URL",
	"BETTER_AUTH_SECRET",
	"DERIVE_MODE",
	"DERIVE_TOKEN",
	"REVIEW_JUDGE",
	"REVIEW_TOKEN",
	"TALENT_EDITION",
	"TALENT_MODULES",
	"TALENT_INSTANCE_NAME",
]);
const DEMO_DATABASE = /(?:^|[_-])(?:demo|sample|test)(?:$|[_-])/i;
const DATABASE_NAME = /^[a-z][a-z0-9_-]{0,62}$/i;

function hasCode(error: unknown, code: string) {
	return error instanceof Error && "code" in error && error.code === code;
}

function postgresUrl(value: string | undefined) {
	const url = URL.parse(value ?? "");
	if (
		!url ||
		!["postgres:", "postgresql:"].includes(url.protocol) ||
		!url.hostname
	)
		throw new Error("DATABASE_URL 必须是有效的 Postgres 主机地址");
	return url;
}

export function demoTarget(env: NodeJS.ProcessEnv, allowCurrentSchema = false) {
	const url = postgresUrl(env.DATABASE_URL);
	const database = url.pathname.slice(1);
	if (
		!DATABASE_NAME.test(database) ||
		url.hash ||
		[...url.searchParams.keys()].some((key) => key !== "options")
	)
		throw new Error("演示 DATABASE_URL 格式无效");
	const options = url.searchParams.getAll("options");
	const schema = options[0]?.match(/^-c search_path=([a-z0-9_]+)$/)?.[1];
	const testSchema =
		allowCurrentSchema &&
		env.NODE_ENV === "test" &&
		options.length === 1 &&
		schema &&
		!schema.endsWith("_catalog") &&
		ownerOf(schema) === process.pid &&
		env.TALENT_CATALOG_SCHEMA === catalogOf(schema);
	if (env.TALENT_SOURCE !== "csv-dir" || env.TALENT_CSV_DIR !== undefined)
		throw new Error(
			"演示只允许自带的合成样例：TALENT_SOURCE=csv-dir，且不能配置 TALENT_CSV_DIR",
		);
	if ((!DEMO_DATABASE.test(database) || options.length > 0) && !testSchema)
		throw new Error(
			"演示只允许库名含 demo、sample 或 test 的数据库，或当前测试临时 schema",
		);
	if (
		!testSchema &&
		env.TALENT_CATALOG_SCHEMA !== undefined &&
		env.TALENT_CATALOG_SCHEMA !== "catalog"
	)
		throw new Error("演示数据库只使用默认 catalog schema");
	return {
		url,
		database,
		schema: testSchema ? schema : "public",
		catalog: testSchema ? catalogOf(schema) : "catalog",
	};
}

export function demoProcessEnv(
	profile: Record<string, string>,
	parent: NodeJS.ProcessEnv,
) {
	const configured = new Set(
		Object.keys(profile).map((key) => key.toUpperCase()),
	);
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(parent))
		if (
			value !== undefined &&
			(SYSTEM_KEY.test(key) || TRANSPORT_KEY.test(key)) &&
			!configured.has(key.toUpperCase())
		)
			env[key] = value;
	return { ...env, ...profile };
}

async function readConfig(file: string) {
	try {
		return await readFile(file, "utf8");
	} catch (error) {
		if (hasCode(error, "ENOENT")) return null;
		throw error;
	}
}

function dotenvLine(key: string, value: string) {
	for (const quote of ["'", '"', "`", ""]) {
		const line = `${key}=${quote}${value}${quote}`;
		if (!/[\r\n]/.test(line) && parseEnv(line)[key] === value) return line;
	}
	throw new Error(`无法复制 ${key}，请在 .env.demo 中配置`);
}

async function createProfile(directory: string, local: NodeJS.ProcessEnv) {
	if (!local.DATABASE_URL)
		throw new Error(
			"首次运行需要在 .env.local 中配置 DATABASE_URL，或自行创建 .env.demo",
		);
	const url = postgresUrl(local.DATABASE_URL);
	url.pathname = DATABASE;
	url.search = "";
	url.hash = "";
	const env = {
		...DEFAULTS,
		DATABASE_URL: url.href,
		BETTER_AUTH_SECRET: randomBytes(32).toString("base64url"),
	};
	const entries = Object.entries(env);
	for (const [key, value] of Object.entries(local))
		if (value !== undefined && MODEL_KEYS.has(key)) entries.push([key, value]);
	const body = entries.map(([key, value]) => dotenvLine(key, value)).join("\n");
	// 两个进程同时初始化时，保留先发布的完整配置。
	const dir = await mkdtemp(join(directory, ".env.demo-"));
	try {
		const temp = join(dir, PROFILE);
		await writeFile(temp, `${body}\n`, { mode: 0o600 });
		await link(temp, join(directory, PROFILE)).catch((error: unknown) => {
			if (!hasCode(error, "EEXIST")) throw error;
		});
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}

function profileOf(text: string) {
	const profile: Record<string, string> = {};
	for (const [index, raw] of text.split("\n").entries()) {
		const line = raw.trim();
		if (!line || line.startsWith("#")) continue;
		const match =
			/^(?:export[ \t]+)?([A-Za-z_][A-Za-z0-9_]*)[ \t]*=[ \t]*(.*)$/.exec(line);
		const key = match?.[1];
		const value = match?.[2] ?? "";
		if (
			!key ||
			!/^(?:"(?:[^"\\]|\\.)*"|'[^']*'|`[^`]*`)[ \t]*(?:#.*)?$|^(?!["'`])/.test(
				value,
			)
		)
			throw new Error(`${PROFILE} 第 ${index + 1} 行需要单行 KEY=VALUE`);
		if (!PROFILE_KEYS.has(key) && !TRANSPORT_KEY.test(key))
			throw new Error(`${PROFILE} 不支持 ${key}`);
		const name = TRANSPORT_KEY.test(key) ? key.toUpperCase() : key;
		if (Object.hasOwn(profile, name))
			throw new Error(`${PROFILE} 重复配置 ${name}`);
		const parsed = parseEnv(line)[key];
		if (parsed === undefined)
			throw new Error(`${PROFILE} 第 ${index + 1} 行需要单行 KEY=VALUE`);
		profile[name] = parsed;
	}
	return profile;
}

async function canonicalPath(path: string): Promise<string> {
	try {
		return await realpath(path);
	} catch (error) {
		if (!hasCode(error, "ENOENT")) throw error;
		const parent = dirname(path);
		if (parent === path) throw error;
		return resolve(await canonicalPath(parent), relative(parent, path));
	}
}

function contains(parent: string, child: string) {
	const path = relative(parent, child);
	return (
		path === "" ||
		(!isAbsolute(path) && path !== ".." && !path.startsWith(`..${sep}`))
	);
}

function postgresAddress(url: URL) {
	const host = url.hostname.toLowerCase();
	const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(host);
	return `${loopback ? "localhost" : host}:${url.port || "5432"}`;
}

export async function loadDemoProfile(directory = ".") {
	const path = join(directory, PROFILE);
	const local = parseEnv(
		(await readConfig(join(directory, ".env.local"))) ?? "",
	);
	let text = await readConfig(path);
	if (text === null) {
		await createProfile(directory, local);
		text = await readFile(path, "utf8");
	}
	const profile = profileOf(text);
	const { DATABASE_URL, BETTER_AUTH_SECRET } = profile;
	if (!DATABASE_URL) throw new Error(".env.demo 需要配置 DATABASE_URL");
	if (
		!BETTER_AUTH_SECRET ||
		BETTER_AUTH_SECRET.length < 32 ||
		BETTER_AUTH_SECRET === local.BETTER_AUTH_SECRET
	)
		throw new Error(
			".env.demo 需要设置至少 32 个字符的独立 BETTER_AUTH_SECRET",
		);
	const env = Object.assign({ ...DEFAULTS }, profile, {
		DATABASE_URL,
		BETTER_AUTH_SECRET,
	});
	const { url, database } = demoTarget(env);
	const normalDatabase = URL.parse(local.DATABASE_URL ?? "");
	if (
		normalDatabase &&
		postgresAddress(normalDatabase) === postgresAddress(url) &&
		normalDatabase.pathname === `/${database}`
	)
		throw new Error(".env.demo 必须使用与 .env.local 不同的数据库");
	if (env.BETTER_AUTH_URL !== DEMO_ORIGIN)
		throw new Error(`.env.demo 的 BETTER_AUTH_URL 必须为 ${DEMO_ORIGIN}`);
	if (
		URL.parse(local.BETTER_AUTH_URL ?? "")?.hostname ===
		new URL(DEMO_ORIGIN).hostname
	)
		throw new Error(
			".env.local 请使用 localhost 作为登录主机，避免与演示共用 Cookie",
		);
	if (!["true", "false"].includes(env.DERIVE_SCHEDULE_ENABLED))
		throw new Error(
			".env.demo 的 DERIVE_SCHEDULE_ENABLED 必须为 true 或 false",
		);
	if (!env.TALENT_FILES_DIR.trim())
		throw new Error(".env.demo 需要设置独立的 TALENT_FILES_DIR");
	const files = await canonicalPath(
		resolve(directory, env.TALENT_FILES_DIR.trim()),
	);
	for (const path of new Set([
		".talent-files",
		local.TALENT_FILES_DIR?.trim() || ".talent-files",
	])) {
		const normal = await canonicalPath(resolve(directory, path));
		if (contains(normal, files) || contains(files, normal))
			throw new Error(".env.demo 的 TALENT_FILES_DIR 必须与常用原件目录分开");
	}
	return env;
}
