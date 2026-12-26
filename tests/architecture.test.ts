import assert from "node:assert/strict";
import { existsSync, globSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

/** 自下而上的五层；路由、组件与应用入口是最外层的界面壳。 */
const LAYERS = [
	"kernel",
	"platform",
	"capabilities",
	"agents",
	"surfaces",
	"app",
] as const;
type Layer = (typeof LAYERS)[number];

function layerOf(file: string): Layer {
	const [top] = relative("src", file).split("/");
	return (LAYERS as readonly string[]).includes(top ?? "")
		? (top as Layer)
		: "app";
}

type Edge = { from: string; to: string; spec: string; typeOnly: boolean };

function resolveSpec(from: string, spec: string): string | null {
	const base = spec.startsWith("#/")
		? join("src", spec.slice(2))
		: spec.startsWith(".")
			? join(dirname(from), spec)
			: null;
	if (base === null) return null;
	for (const candidate of [
		base,
		`${base}.ts`,
		`${base}.tsx`,
		join(base, "index.ts"),
		join(base, "index.tsx"),
	])
		if (
			existsSync(join(ROOT, candidate)) &&
			statSync(join(ROOT, candidate)).isFile()
		)
			return candidate;
	return null;
}

function edgesOf(file: string): Edge[] {
	const text = readFileSync(join(ROOT, file), "utf8");
	const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
	const edges: Edge[] = [];
	const add = (spec: string, typeOnly: boolean) => {
		const to = resolveSpec(file, spec);
		if (to) edges.push({ from: file, to, spec, typeOnly });
	};
	const visit = (node: ts.Node) => {
		if (
			ts.isImportDeclaration(node) &&
			ts.isStringLiteral(node.moduleSpecifier)
		) {
			const clause = node.importClause;
			const named = clause?.namedBindings;
			const typeOnly = Boolean(
				clause &&
					(clause.isTypeOnly ||
						(!clause.name &&
							named &&
							ts.isNamedImports(named) &&
							named.elements.length > 0 &&
							named.elements.every((e) => e.isTypeOnly))),
			);
			add(node.moduleSpecifier.text, typeOnly);
		} else if (
			ts.isExportDeclaration(node) &&
			node.moduleSpecifier &&
			ts.isStringLiteral(node.moduleSpecifier)
		)
			add(node.moduleSpecifier.text, node.isTypeOnly);
		else if (
			ts.isCallExpression(node) &&
			node.expression.kind === ts.SyntaxKind.ImportKeyword &&
			node.arguments[0] &&
			ts.isStringLiteral(node.arguments[0])
		)
			add(node.arguments[0].text, false);
		else if (
			ts.isImportTypeNode(node) &&
			ts.isLiteralTypeNode(node.argument) &&
			ts.isStringLiteral(node.argument.literal)
		)
			add(node.argument.literal.text, true);
		ts.forEachChild(node, visit);
	};
	visit(source);
	return edges;
}

const SOURCES = globSync("src/**/*.{ts,tsx}", { cwd: ROOT }).filter(
	(file) => !file.endsWith("routeTree.gen.ts"),
);
const EDGES = SOURCES.flatMap(edgesOf);

const rank = (layer: Layer) => LAYERS.indexOf(layer);

test("五层只向下依赖：核心、平台、能力、智能体、入口，界面壳在最外层；连类型引用也不例外", () => {
	const upward = EDGES.filter(
		(edge) => rank(layerOf(edge.to)) > rank(layerOf(edge.from)),
	).map((e) => `${e.from} → ${e.to}${e.typeOnly ? "（类型）" : ""}`);
	assert.deepEqual(upward, [], "下层不能引用上层");
	for (const legacy of [
		"db",
		"lib",
		"server",
		"corpus",
		"search",
		"ingestion",
		"identity",
		"storage",
	])
		assert.equal(
			existsSync(join(ROOT, "src", legacy)),
			false,
			`src/${legacy} 已并入五层，不应再出现`,
		);
});

test("语料与搜索两个能力域互不引用", () => {
	const domain = (file: string) =>
		file.startsWith("src/capabilities/corpus/")
			? "corpus"
			: file.startsWith("src/capabilities/search/")
				? "search"
				: null;
	const crossing = EDGES.filter((edge) => {
		const from = domain(edge.from);
		const to = domain(edge.to);
		return from && to && from !== to;
	}).map((e) => `${e.from} → ${e.to}`);
	assert.deepEqual(crossing, []);
});

test("语料域不引用资料入库域：同步只管 HRIS 自己那份资料", () => {
	const crossing = EDGES.filter(
		(edge) =>
			edge.from.startsWith("src/capabilities/corpus/") &&
			edge.to.startsWith("src/capabilities/ingestion/"),
	).map((e) => `${e.from} → ${e.to}`);
	assert.deepEqual(crossing, []);
});

test("资料入库域不引用外部人才库域：入库只提供底层解析与资料投影", () => {
	const crossing = EDGES.filter(
		(edge) =>
			edge.from.startsWith("src/capabilities/ingestion/") &&
			edge.to.startsWith("src/capabilities/pool/"),
	).map((e) => `${e.from} → ${e.to}`);
	assert.deepEqual(crossing, []);
});

test("生成式模型调用只在智能体层发起", () => {
	const callers = EDGES.filter(
		(edge) =>
			edge.to === "src/platform/ai/runtime.ts" &&
			!edge.typeOnly &&
			layerOf(edge.from) !== "agents",
	).map((e) => e.from);
	assert.deepEqual(callers, []);
});

test("服务启动时登记模型调用的度量，开发与生产走同一个入口", () => {
	assert.match(
		readFileSync(join(ROOT, "src/server.ts"), "utf8"),
		/^observeModelCalls\(logModelCall\);$/m,
	);
});

test("交给看不到人名的一方之前，脱敏只有一个出口", () => {
	const users = SOURCES.filter((file) =>
		/\bblindRedactor\b/.test(readFileSync(join(ROOT, file), "utf8")),
	);
	assert.deepEqual(users.sort(), [
		"src/kernel/redaction.ts",
		"src/platform/db/blind-redactors.ts",
	]);
});

test("审计只有一个写入出口", () => {
	const scripts = globSync("scripts/**/*.{ts,tsx}", { cwd: ROOT });
	const users = [...SOURCES, ...scripts].filter((file) =>
		/\bauditEvent\b|\b(?:insert\s+into|update|delete\s+from)\s+"?audit_event\b/i.test(
			readFileSync(join(ROOT, file), "utf8"),
		),
	);
	assert.deepEqual(users.sort(), [
		"src/platform/audit/audit.ts",
		"src/platform/db/schema.ts",
	]);
});

test("核心层是纯代码：不碰服务端、数据库与 Node 内置模块；schema 供 drizzle-kit 直接加载", () => {
	const impure =
		/^(?:@tanstack\/react-start\/server-only|pg|pg-boss|drizzle-orm(?:\/.*)?|node:.*|ai|@ai-sdk\/.*)$/;
	for (const file of SOURCES.filter((f) => layerOf(f) === "kernel")) {
		const text = readFileSync(join(ROOT, file), "utf8");
		const specs = [...text.matchAll(/\bfrom\s+"([^"]+)"|import\s+"([^"]+)"/g)]
			.map((m) => m[1] ?? m[2] ?? "")
			.filter((spec) => impure.test(spec));
		assert.deepEqual(specs, [], `${file} 不应依赖 ${specs.join("、")}`);
	}
	assert.doesNotMatch(
		readFileSync(join(ROOT, "src/platform/db/schema.ts"), "utf8"),
		/server-only/,
		"schema.ts 由 drizzle-kit 以 CJS 加载，不能引入 server-only",
	);
	assert.match(
		readFileSync(join(ROOT, "drizzle.config.ts"), "utf8"),
		/schema: "\.\/src\/platform\/db\/schema\.ts"/,
	);
});

/** 源文件里最外层的模板与字符串，嵌在 ${} 里的片段算在外层那一条里。 */
function sqlTexts(file: string): string[] {
	const text = readFileSync(join(ROOT, file), "utf8");
	const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
	const found: string[] = [];
	const visit = (node: ts.Node) => {
		if (ts.isTemplateLiteral(node) || ts.isStringLiteral(node))
			found.push(node.getText(source));
		else ts.forEachChild(node, visit);
	};
	visit(source);
	return found;
}

/** 直接读说法表的每一层查询：取最近一对括号之内的文字，再把更深的括号抹掉。 */
function phraseReads(text: string): string[] {
	return [...text.matchAll(/\b(?:from|join|into)\s+"?phrase\b/gi)].map(
		({ index }) => {
			let start = index;
			for (let depth = 0; start > 0; start--) {
				if (text[start - 1] === ")") depth++;
				else if (text[start - 1] === "(" && depth-- === 0) break;
			}
			let end = index;
			for (let depth = 0; end < text.length; end++) {
				if (text[end] === "(") depth++;
				else if (text[end] === ")" && depth-- === 0) break;
			}
			let level = text.slice(start, end);
			for (let before = ""; before !== level; ) {
				before = level;
				level = level.replace(/\([^()]*\)/g, "");
			}
			return level.replace(/\s+/g, " ").trim();
		},
	);
}

/** 同一层里连着 experience_phrase 才算经过经历；没连的只许交出编号。 */
const barePhraseReads = (text: string) =>
	phraseReads(text).filter(
		(level) =>
			!/\bexperience_phrase\b/.test(level) &&
			!/^select p\.id from phrase p where /.test(level),
	);

test("说法的文字只能经看得见的经历取出：说法表自己没有行级安全", () => {
	const importing = SOURCES.filter(
		(file) =>
			file !== "src/platform/db/schema.ts" &&
			/import\s*(?:type\s*)?\{[^}]*\bphrase\b[^}]*\}\s*from\s*"#\/platform\/db\/schema"/.test(
				readFileSync(join(ROOT, file), "utf8"),
			),
	);
	assert.deepEqual(importing, [], "不用表对象绕开下面的检查");
	const allowed: Record<string, RegExp> = {
		"src/capabilities/corpus/phrases.ts":
			/^`(?:insert into phrase |delete from phrase p )/,
		// 词表整理以属主身份看全部语料，不经查看者的只读角色。
		"src/capabilities/corpus/vocabulary.ts":
			/^select (?:p\.id, p\.text as word from phrase p where|pair\.word, p\.text as other,) /,
	};
	const bare = SOURCES.flatMap((file) =>
		sqlTexts(file)
			.flatMap(barePhraseReads)
			.map((level) => ({ file, level })),
	);
	for (const { file, level } of bare)
		assert.match(level, allowed[file] ?? /$^/, `${file} 直接取了说法的文字`);
	const search = "src/capabilities/search/phrases.ts";
	const byId = sqlTexts(search).filter((text) =>
		text.includes("select p.id from phrase p"),
	);
	assert.equal(byId.length, 1, "检索先取命中的编号");
	for (const leaking of ["p.text", "p.id, p.text", "*"])
		assert.equal(
			barePhraseReads(
				(byId[0] ?? "").replace("select p.id from", `select ${leaking} from`),
			).length,
			1,
			`改成 select ${leaking} 要拦得住`,
		);
});

test("读取全部模块的快照只在快照与审计回看两处出现", () => {
	const scripts = globSync("scripts/**/*.{ts,tsx}", { cwd: ROOT });
	const users = [...SOURCES, ...scripts]
		.filter((file) =>
			/\bwithAuditSnapshot\b/.test(readFileSync(join(ROOT, file), "utf8")),
		)
		.sort();
	assert.deepEqual(users, [
		"src/platform/audit/audit.ts",
		"src/platform/db/snapshot.ts",
	]);
});

test("每项能力都声明模块、数据等级、入口与审计；删除与管理类命令不落到助手和外部令牌", async () => {
	process.env.DATABASE_URL ??= "postgres://architecture-test.invalid/none";
	const { COMMANDS, QUERIES } = await import("#/capabilities/catalog");
	const { workspaceQueries } = await import("#/agents/workspace/queries");
	const { CHANNELS } = await import("#/capabilities/registry");
	const { TRUST_ZONES } = await import("#/kernel/trust-zones");
	const { MODULE_IDS } = await import("#/kernel/modules");
	const modules = new Set<string>(["core", ...MODULE_IDS]);
	const ids = new Set<string>();
	const tools = new Set<string>();
	for (const query of workspaceQueries()) {
		assert.ok(modules.has(query.module), `${query.id} 的模块`);
		assert.ok(
			(TRUST_ZONES as readonly string[]).includes(query.privacy),
			`${query.id} 的数据等级`,
		);
		assert.ok(query.channels.length > 0, `${query.id} 的入口`);
		assert.ok(
			query.audit === "none" ||
				(Array.isArray(query.audit) && query.audit.length > 0),
			`${query.id} 的审计`,
		);
		for (const channel of query.channels)
			assert.ok((CHANNELS as readonly string[]).includes(channel));
		const projected = query.channels.some((channel) => channel !== "ui");
		assert.equal(
			Boolean(query.toolName && query.activity),
			projected,
			`${query.id} 投射到助手或 MCP 时要有工具名与进度说法，只在界面上用的不带`,
		);
		if (query.toolName) tools.add(query.toolName);
		ids.add(query.id);
	}
	assert.equal(ids.size, QUERIES.length + 1, "能力编号不重复");
	assert.equal(
		tools.size,
		workspaceQueries().filter((q) => q.toolName).length,
		"工具名不重复",
	);
	assert.ok(
		QUERIES.some((q) => q.channels.length === 1 && q.channels[0] === "ui"),
		"界面专用的只读能力也登记在同一份目录里",
	);
	for (const command of Object.values(COMMANDS)) {
		assert.ok(modules.has(command.module), `${command.kind} 的模块`);
		assert.ok(command.channels.length > 0, `${command.kind} 的入口`);
		assert.equal(typeof command.execute, "function", `${command.kind} 的执行`);
		// 预检与执行是同一个事务函数，审计由执行器在同一个事务里统一写：命令不再各自声明。
		for (const retired of ["refs", "target", "plan", "commit", "audit"])
			assert.ok(!(retired in command), `${command.kind} 不该再有 ${retired}`);
		if (command.effect !== "mutate")
			assert.deepEqual(
				[...command.channels],
				["ui"],
				`${command.kind} 只能在界面上逐条执行`,
			);
	}
});

test("预检用的事实表已经删除，执行器不再有令牌可写的旁路", () => {
	assert.ok(!SOURCES.includes("src/capabilities/facts.ts"));
	for (const file of [
		"src/capabilities/executor.ts",
		"src/platform/auth/access.ts",
		"src/surfaces/mcp/workspace-mcp.ts",
	])
		assert.doesNotMatch(
			readFileSync(join(ROOT, file), "utf8"),
			/canWrite\b/,
			file,
		);
});

test("RPC 入口只经能力层、智能体与核心层，平台里只用认证身份", () => {
	const allowed = (file: string) =>
		file.startsWith("src/capabilities/") ||
		file.startsWith("src/agents/") ||
		file.startsWith("src/kernel/") ||
		file.startsWith("src/surfaces/rpc/") ||
		file === "src/platform/auth/access.ts";
	const rpc = EDGES.filter((edge) => edge.from.startsWith("src/surfaces/rpc/"));
	assert.ok(rpc.length > 30, "RPC 入口都在检查范围内");
	assert.deepEqual(
		rpc.filter((edge) => !allowed(edge.to)).map((e) => `${e.from} → ${e.to}`),
		[],
	);
});

test("入口层不碰数据库与快照，读写都经能力层", () => {
	const direct = EDGES.filter(
		(edge) =>
			layerOf(edge.from) === "surfaces" &&
			edge.to.startsWith("src/platform/db/"),
	).map((e) => `${e.from} → ${e.to}`);
	assert.deepEqual(direct, []);
});

test("接口路由只转交给入口层，认证路由转交给认证平台", () => {
	const routed = EDGES.filter((edge) =>
		edge.from.startsWith("src/routes/api/"),
	);
	assert.ok(routed.length > 0);
	const direct = routed
		.filter(
			(edge) =>
				!edge.to.startsWith("src/surfaces/") &&
				edge.to !== "src/platform/auth/auth.ts",
		)
		.map((e) => `${e.from} → ${e.to}`);
	assert.deepEqual(direct, []);
});

/** 打进浏览器包的界面代码：页面路由与组件。接口路由只在服务端执行，另有规则。 */
function isBrowserCode(file: string): boolean {
	return (
		file.startsWith("src/components/") ||
		(file.startsWith("src/routes/") && !file.startsWith("src/routes/api/"))
	);
}

test("界面代码只引用核心层与 RPC 入口：不碰平台、能力、智能体、其他入口与服务端启动代码，连类型引用也不例外", () => {
	const allowed = (file: string) =>
		isBrowserCode(file) ||
		file.startsWith("src/kernel/") ||
		file.startsWith("src/surfaces/rpc/") ||
		file === "src/router.tsx" ||
		file === "src/routeTree.gen.ts";
	const browser = SOURCES.filter(isBrowserCode);
	assert.ok(browser.length > 100, "路由与组件都在检查范围内");
	const crossing = EDGES.filter(
		(edge) => isBrowserCode(edge.from) && !allowed(edge.to),
	).map((e) => `${e.from} → ${e.to}${e.typeOnly ? "（类型）" : ""}`);
	assert.deepEqual(crossing, []);
	// 核心层被界面代码直接打包，自己也不能把服务端模块带进来。
	const leaking = EDGES.filter(
		(edge) =>
			edge.from.startsWith("src/kernel/") && !edge.to.startsWith("src/kernel/"),
	).map((e) => `${e.from} → ${e.to}`);
	assert.deepEqual(leaking, []);
});

test("入口层按通道分开：RPC、MCP、HTTP 与后台任务", () => {
	const surfaces = SOURCES.filter((f) => layerOf(f) === "surfaces")
		.map((f) => relative("src/surfaces", f))
		.sort();
	for (const file of surfaces)
		assert.match(
			file,
			/^(?:rpc\/[a-z-]+-functions|mcp\/[a-z-]+|http\/[a-z-]+|jobs)\.ts$/,
			`${file} 不在约定的入口位置`,
		);
	assert.ok(surfaces.includes("jobs.ts"), "后台任务的注册入口");
});

test("查询编译与核验入口各自独立，确定性执行路径不触发核验", () => {
	const entries = [
		"src/agents/search/runner.ts",
		"src/capabilities/search/execute.ts",
	];
	const seen = new Set(entries);
	for (const file of seen)
		for (const edge of EDGES) {
			if (edge.from === file && !edge.typeOnly) seen.add(edge.to);
		}
	for (const file of [
		"src/agents/search/verify.ts",
		"src/agents/search/assess.ts",
		"src/capabilities/search/verify.ts",
	])
		assert.ok(!seen.has(file), file);
});
