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

const SOURCE_FILES = new Map<string, ts.SourceFile>();
function sourceFileOf(file: string): ts.SourceFile {
	let cached = SOURCE_FILES.get(file);
	if (!cached) {
		cached = ts.createSourceFile(
			file,
			readFileSync(join(ROOT, file), "utf8"),
			ts.ScriptTarget.Latest,
			true,
		);
		SOURCE_FILES.set(file, cached);
	}
	return cached;
}

function edgesOf(file: string): Edge[] {
	const source = sourceFileOf(file);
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

test("业务层禁止直调生成式 AI SDK 绕过 runtime.ts", () => {
	const ALLOWED_AI_VALUES = new Set(["tool", "jsonSchema", "APICallError"]);
	const violations: string[] = [];
	const targetLayers = new Set<Layer>(["capabilities", "agents", "surfaces"]);
	for (const file of SOURCES.filter((f) => targetLayers.has(layerOf(f)))) {
		const source = sourceFileOf(file);
		const checkSpecifier = (
			spec: string,
			kind: "import" | "export" | "dynamic",
			node: ts.Node,
		) => {
			if (spec !== "ai" && !spec.startsWith("@ai-sdk/")) return;
			if (kind === "dynamic") {
				violations.push(`${file} 动态导入 ${spec}`);
				return;
			}
			if (spec.startsWith("@ai-sdk/")) {
				if (ts.isImportDeclaration(node) && node.importClause?.isTypeOnly)
					return;
				if (ts.isExportDeclaration(node) && node.isTypeOnly) return;
				violations.push(`${file} 直接引用 ${spec}`);
				return;
			}
			if (ts.isImportDeclaration(node)) {
				const clause = node.importClause;
				if (!clause) {
					violations.push(`${file} 副作用导入 ai`);
					return;
				}
				if (clause.isTypeOnly) return;
				if (clause.name) violations.push(`${file} 默认导入 ai`);
				const bindings = clause.namedBindings;
				if (!bindings) return;
				if (ts.isNamespaceImport(bindings)) {
					violations.push(`${file} 命名空间导入 ai`);
					return;
				}
				for (const el of bindings.elements) {
					if (el.isTypeOnly) continue;
					const imported = el.propertyName?.text ?? el.name.text;
					if (!ALLOWED_AI_VALUES.has(imported))
						violations.push(`${file} 从 ai 导入 ${imported}`);
				}
				return;
			}
			if (ts.isExportDeclaration(node)) {
				if (node.isTypeOnly) return;
				if (!node.exportClause || !ts.isNamedExports(node.exportClause)) {
					violations.push(`${file} 透传导出 ai`);
					return;
				}
				for (const el of node.exportClause.elements) {
					if (el.isTypeOnly) continue;
					const exported = el.propertyName?.text ?? el.name.text;
					if (!ALLOWED_AI_VALUES.has(exported))
						violations.push(`${file} 从 ai 导出 ${exported}`);
				}
			}
		};
		const visit = (node: ts.Node) => {
			if (
				ts.isImportDeclaration(node) &&
				ts.isStringLiteral(node.moduleSpecifier)
			)
				checkSpecifier(node.moduleSpecifier.text, "import", node);
			else if (
				ts.isExportDeclaration(node) &&
				node.moduleSpecifier &&
				ts.isStringLiteral(node.moduleSpecifier)
			)
				checkSpecifier(node.moduleSpecifier.text, "export", node);
			else if (
				ts.isCallExpression(node) &&
				node.expression.kind === ts.SyntaxKind.ImportKeyword &&
				node.arguments[0] &&
				ts.isStringLiteral(node.arguments[0])
			)
				checkSpecifier(node.arguments[0].text, "dynamic", node);
			ts.forEachChild(node, visit);
		};
		visit(source);
	}
	assert.deepEqual(violations, []);
});

test("全仓 RPC 入口统一经鉴权与错误净化中间件", () => {
	const PUBLIC_RPC: Record<string, ReadonlySet<string>> = {
		"src/surfaces/rpc/auth-functions.ts": new Set([
			"loadDeployment",
			"currentUser",
		]),
	};
	// 确认 createServerFn 不在 rpc/*-functions.ts 之外出现
	const strayServerFns: string[] = [];
	for (const file of SOURCES) {
		if (/^src\/surfaces\/rpc\/[a-z-]+-functions\.ts$/.test(file)) continue;
		const source = sourceFileOf(file);
		const scan = (node: ts.Node) => {
			if (
				ts.isCallExpression(node) &&
				ts.isIdentifier(node.expression) &&
				node.expression.text === "createServerFn"
			)
				strayServerFns.push(file);
			ts.forEachChild(node, scan);
		};
		scan(source);
	}
	assert.deepEqual(strayServerFns, [], "createServerFn 只能在 RPC 入口定义");

	// 核对 auth-functions.ts 自身：authenticated 与 requireAbility 均套在 sanitized 之上
	const authSource = sourceFileOf("src/surfaces/rpc/auth-functions.ts");
	const hasSanitizedMiddleware = (node: ts.Node): boolean => {
		let ok = false;
		const scan = (child: ts.Node) => {
			if (
				ts.isCallExpression(child) &&
				ts.isPropertyAccessExpression(child.expression) &&
				child.expression.name.text === "middleware" &&
				child.arguments[0] &&
				ts.isArrayLiteralExpression(child.arguments[0]) &&
				child.arguments[0].elements.some(
					(el) => ts.isIdentifier(el) && el.text === "sanitized",
				)
			)
				ok = true;
			ts.forEachChild(child, scan);
		};
		scan(node);
		return ok;
	};
	let checkedAuthenticated = false;
	let checkedRequireAbility = false;
	for (const stmt of authSource.statements) {
		if (ts.isVariableStatement(stmt)) {
			for (const decl of stmt.declarationList.declarations) {
				if (ts.isIdentifier(decl.name) && decl.name.text === "authenticated") {
					checkedAuthenticated = true;
					assert.ok(
						decl.initializer && hasSanitizedMiddleware(decl.initializer),
						"authenticated 必须挂载 sanitized 中间件",
					);
				}
			}
		} else if (
			ts.isFunctionDeclaration(stmt) &&
			stmt.name?.text === "requireAbility"
		) {
			checkedRequireAbility = true;
			assert.ok(
				stmt.body && hasSanitizedMiddleware(stmt.body),
				"requireAbility 必须挂载 sanitized 中间件",
			);
		}
	}
	assert.ok(checkedAuthenticated && checkedRequireAbility);

	const rpcFiles = SOURCES.filter((file) =>
		/^src\/surfaces\/rpc\/[a-z-]+-functions\.ts$/.test(file),
	);
	let checkedCount = 0;
	const violations: string[] = [];

	for (const file of rpcFiles) {
		const source = sourceFileOf(file);
		const isAuthFile = file === "src/surfaces/rpc/auth-functions.ts";
		const authIdents = new Set<string>(isAuthFile ? ["authenticated"] : []);
		const abilityFns = new Set<string>(isAuthFile ? ["requireAbility"] : []);
		const sanitizedIdents = new Set<string>(isAuthFile ? ["sanitized"] : []);

		// 收集从 ./auth-functions 导入的中间件符号
		for (const stmt of source.statements) {
			if (
				!ts.isImportDeclaration(stmt) ||
				!ts.isStringLiteral(stmt.moduleSpecifier)
			)
				continue;
			if (
				resolveSpec(file, stmt.moduleSpecifier.text) !==
				"src/surfaces/rpc/auth-functions.ts"
			)
				continue;
			const bindings = stmt.importClause?.namedBindings;
			if (!bindings || !ts.isNamedImports(bindings)) continue;
			for (const el of bindings.elements) {
				if (el.isTypeOnly) continue;
				const imported = el.propertyName?.text ?? el.name.text;
				if (imported === "authenticated") authIdents.add(el.name.text);
				if (imported === "requireAbility") abilityFns.add(el.name.text);
			}
		}

		// 收集本文件顶层由 authenticated / requireAbility(...) 派生的只读别名
		const isAuthMiddlewareExpr = (expr: ts.Expression): boolean => {
			if (ts.isIdentifier(expr)) return authIdents.has(expr.text);
			if (ts.isCallExpression(expr) && ts.isIdentifier(expr.expression))
				return abilityFns.has(expr.expression.text);
			return false;
		};
		for (const stmt of source.statements) {
			if (!ts.isVariableStatement(stmt)) continue;
			for (const decl of stmt.declarationList.declarations) {
				if (
					ts.isIdentifier(decl.name) &&
					decl.initializer &&
					isAuthMiddlewareExpr(decl.initializer)
				)
					authIdents.add(decl.name.text);
			}
		}

		// 检查文件中每一处 createServerFn(...) 调用链
		const visit = (node: ts.Node) => {
			if (
				ts.isCallExpression(node) &&
				ts.isIdentifier(node.expression) &&
				node.expression.text === "createServerFn"
			) {
				checkedCount++;
				const middlewares: ts.Expression[] = [];
				let cur: ts.Node = node;
				while (cur.parent) {
					if (
						ts.isPropertyAccessExpression(cur.parent) &&
						cur.parent.expression === cur &&
						ts.isCallExpression(cur.parent.parent) &&
						cur.parent.parent.expression === cur.parent
					) {
						const method = cur.parent.name.text;
						const call = cur.parent.parent;
						if (
							method === "middleware" &&
							call.arguments[0] &&
							ts.isArrayLiteralExpression(call.arguments[0])
						) {
							for (const el of call.arguments[0].elements) middlewares.push(el);
						}
						cur = call;
					} else {
						break;
					}
				}
				const fnName =
					cur.parent &&
					ts.isVariableDeclaration(cur.parent) &&
					ts.isIdentifier(cur.parent.name)
						? cur.parent.name.text
						: "<anonymous>";
				const isPublic = PUBLIC_RPC[file]?.has(fnName) ?? false;
				if (middlewares.length === 0) {
					violations.push(`${file}:${fnName} 缺少 .middleware(...)`);
				} else if (isPublic) {
					if (
						!middlewares.some(
							(m) => ts.isIdentifier(m) && sanitizedIdents.has(m.text),
						)
					)
						violations.push(`${file}:${fnName}（公开白名单）缺少 sanitized`);
				} else if (!middlewares.some(isAuthMiddlewareExpr)) {
					violations.push(
						`${file}:${fnName} 缺少 authenticated 或 requireAbility(...)`,
					);
				}
			}
			ts.forEachChild(node, visit);
		};
		visit(source);
	}

	assert.ok(checkedCount > 50, `应覆盖全部 RPC，实际仅检出 ${checkedCount}`);
	assert.deepEqual(violations, []);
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

/** 同一层里须以非外连接的方式连着 experience_phrase 才算经过经历；没连的只许交出编号。 */
const innerJoinsExperiencePhrase = (level: string): boolean => {
	// 外连接或交叉连接不能过滤掉无可见经历的说法行
	if (
		/\b(?:left|full|cross)\s+(?:outer\s+)?join\s+"?experience_phrase\b/i.test(
			level,
		) ||
		/\b(?:right|full)\s+(?:outer\s+)?join\s+"?phrase\b/i.test(level)
	)
		return false;
	return /\b(?:from|join|into|,)\s+"?experience_phrase\b/i.test(level);
};

const barePhraseReads = (text: string) =>
	phraseReads(text).filter(
		(level) =>
			!innerJoinsExperiencePhrase(level) &&
			!/^select p\.id from phrase p where /.test(level),
	);

test("说法的文字只能经看得见的经历取出：说法表自己没有行级安全", () => {
	const importing: string[] = [];
	for (const file of SOURCES) {
		if (file === "src/platform/db/schema.ts") continue;
		const source = sourceFileOf(file);
		const visit = (node: ts.Node) => {
			if (
				ts.isImportDeclaration(node) &&
				ts.isStringLiteral(node.moduleSpecifier) &&
				resolveSpec(file, node.moduleSpecifier.text) ===
					"src/platform/db/schema.ts"
			) {
				const bindings = node.importClause?.namedBindings;
				if (bindings && ts.isNamespaceImport(bindings)) {
					if (file !== "src/platform/db/index.ts")
						importing.push(`${file}（import * as）`);
				} else if (bindings && ts.isNamedImports(bindings)) {
					for (const el of bindings.elements) {
						const name = el.propertyName?.text ?? el.name.text;
						if (name === "phrase") importing.push(`${file}（导入 phrase）`);
					}
				}
			} else if (
				ts.isExportDeclaration(node) &&
				node.moduleSpecifier &&
				ts.isStringLiteral(node.moduleSpecifier) &&
				resolveSpec(file, node.moduleSpecifier.text) ===
					"src/platform/db/schema.ts"
			) {
				if (!node.exportClause || !ts.isNamedExports(node.exportClause))
					importing.push(`${file}（export *）`);
				else {
					for (const el of node.exportClause.elements) {
						const name = el.propertyName?.text ?? el.name.text;
						if (name === "phrase") importing.push(`${file}（导出 phrase）`);
					}
				}
			} else if (
				ts.isCallExpression(node) &&
				node.expression.kind === ts.SyntaxKind.ImportKeyword &&
				node.arguments[0] &&
				ts.isStringLiteral(node.arguments[0]) &&
				resolveSpec(file, node.arguments[0].text) ===
					"src/platform/db/schema.ts"
			) {
				importing.push(`${file}（动态导入 schema）`);
			}
			ts.forEachChild(node, visit);
		};
		visit(source);
	}
	assert.deepEqual(importing, [], "不用表对象绕开下面的检查");
	assert.doesNotMatch(
		readFileSync(join(ROOT, "src/platform/db/index.ts"), "utf8"),
		/\bschema\s*(?:\.\s*phrase\b|\[\s*["']phrase["']\s*\])/,
		"db/index.ts 仅传 schema 给 drizzle，不应直接引用 schema.phrase",
	);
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
	for (const outerJoinBypass of [
		"select p.text from phrase p left join experience_phrase ep on ep.phrase_id = p.id",
		"select p.text from phrase p left outer join experience_phrase ep on ep.phrase_id = p.id",
		"select p.text from phrase p full join experience_phrase ep on ep.phrase_id = p.id",
		"select p.text from phrase p cross join experience_phrase ep",
		"select p.text from experience_phrase ep right join phrase p on ep.phrase_id = p.id",
		"select p.text from experience_phrase ep full outer join phrase p on ep.phrase_id = p.id",
	])
		assert.equal(
			barePhraseReads(outerJoinBypass).length,
			1,
			`外连接绕过要拦得住：${outerJoinBypass}`,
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

test("路由内 - 前缀私有文件与目录不得跨父路由被导入", () => {
	// 根路由器挂接全局错误兜底页是唯一允许的路由外引用
	const ROUTER_EXEMPT = new Set([
		"src/router.tsx → src/routes/-components/dead-end.tsx",
	]);
	const violations: string[] = [];
	for (const edge of EDGES) {
		if (!edge.to.startsWith("src/routes/")) continue;
		const segments = relative("src/routes", edge.to).split("/");
		for (let i = 0; i < segments.length; i++) {
			if (!segments[i]?.startsWith("-")) continue;
			const ownerDir =
				i === 0 ? "src/routes" : join("src/routes", ...segments.slice(0, i));
			if (!edge.from.startsWith(`${ownerDir}/`)) {
				const key = `${edge.from} → ${edge.to}`;
				if (!ROUTER_EXEMPT.has(key)) violations.push(key);
				break;
			}
		}
	}
	assert.deepEqual(violations, []);
});

test("触及数据库或模型路由的服务端模块必须声明 server-only（schema 与纯片段助手除外）", () => {
	const hasServerOnly = (file: string): boolean => {
		const source = sourceFileOf(file);
		return source.statements.some(
			(stmt) =>
				ts.isImportDeclaration(stmt) &&
				ts.isStringLiteral(stmt.moduleSpecifier) &&
				stmt.moduleSpecifier.text === "@tanstack/react-start/server-only",
		);
	};

	// platform/db 下不接触数据库连接与运行时的纯 SQL/哈希片段文件与 schema.ts（供 drizzle-kit CJS 加载）
	const PURE_DB_HELPERS = new Set([
		"src/platform/db/schema.ts",
		"src/platform/db/access.ts",
		"src/platform/db/catalog-schema.ts",
		"src/platform/db/catalog.ts",
		"src/platform/db/content-key.ts",
		"src/platform/db/identity-keys.ts",
		"src/platform/db/person-role.ts",
		"src/platform/db/touch-order.ts",
	]);

	// 1. platform/ai 下全部模块均须声明 server-only
	const missingAi = SOURCES.filter(
		(file) => file.startsWith("src/platform/ai/") && !hasServerOnly(file),
	);
	assert.deepEqual(missingAi, [], "platform/ai 模块都应声明 server-only");

	// 2. platform/db 下除白名单外全部模块均须声明 server-only；白名单纯助手不得触碰连接池或 pg
	const missingDb = SOURCES.filter(
		(file) =>
			file.startsWith("src/platform/db/") &&
			!PURE_DB_HELPERS.has(file) &&
			!hasServerOnly(file),
	);
	assert.deepEqual(missingDb, [], "platform/db 服务端模块都应声明 server-only");
	const impureHelpers: string[] = [];
	for (const file of PURE_DB_HELPERS) {
		const source = sourceFileOf(file);
		for (const stmt of source.statements) {
			if (
				!ts.isImportDeclaration(stmt) ||
				!ts.isStringLiteral(stmt.moduleSpecifier)
			)
				continue;
			const spec = stmt.moduleSpecifier.text;
			const resolved = resolveSpec(file, spec);
			if (
				/^(?:pg|pg-boss|drizzle-orm\/node-postgres)$/.test(spec) ||
				resolved === "src/platform/db/index.ts"
			)
				impureHelpers.push(`${file} → ${spec}`);
		}
	}
	assert.deepEqual(impureHelpers, [], "纯 SQL/哈希助手不得引入数据库连接");

	// 3. 任何非 server.ts 源码若以值导入 platform/ai/**、schema.ts 或带 server-only 的 platform/db/**，自身亦须声明 server-only
	const serverModules = new Set(
		SOURCES.filter(
			(file) =>
				file.startsWith("src/platform/ai/") ||
				file === "src/platform/db/schema.ts" ||
				(file.startsWith("src/platform/db/") && hasServerOnly(file)),
		),
	);
	const missingCallers = [
		...new Set(
			EDGES.filter(
				(edge) =>
					!edge.typeOnly &&
					edge.from !== "src/server.ts" &&
					serverModules.has(edge.to) &&
					!hasServerOnly(edge.from),
			).map((edge) => edge.from),
		),
	].sort();
	assert.deepEqual(
		missingCallers,
		[],
		"触及数据库或模型端点的服务端模块须声明 server-only",
	);
});

test("语料处理器不直连 MCP 或对话代理；搜索匹配 RPC 必须经带审计的只读能力", () => {
	// 1. solver.ts 禁止导入 @modelcontextprotocol/* 或 runtime.ts 的 runAgent
	const solverFile = "src/agents/corpus/solver.ts";
	const solverSource = sourceFileOf(solverFile);
	const solverViolations: string[] = [];
	const scanSolver = (node: ts.Node) => {
		if (
			ts.isImportDeclaration(node) &&
			ts.isStringLiteral(node.moduleSpecifier)
		) {
			const spec = node.moduleSpecifier.text;
			if (spec.startsWith("@modelcontextprotocol/"))
				solverViolations.push(`导入 ${spec}`);
			if (resolveSpec(solverFile, spec) === "src/platform/ai/runtime.ts") {
				const bindings = node.importClause?.namedBindings;
				if (bindings && ts.isNamespaceImport(bindings))
					solverViolations.push("命名空间导入 runtime.ts");
				else if (bindings && ts.isNamedImports(bindings)) {
					for (const el of bindings.elements) {
						const name = el.propertyName?.text ?? el.name.text;
						if (name === "runAgent") solverViolations.push("导入 runAgent");
					}
				}
			}
		} else if (
			ts.isCallExpression(node) &&
			node.expression.kind === ts.SyntaxKind.ImportKeyword &&
			node.arguments[0] &&
			ts.isStringLiteral(node.arguments[0]) &&
			node.arguments[0].text.startsWith("@modelcontextprotocol/")
		) {
			solverViolations.push(`动态导入 ${node.arguments[0].text}`);
		}
		ts.forEachChild(node, scanSolver);
	};
	scanSolver(solverSource);
	assert.deepEqual(solverViolations, []);

	// 2. search-functions.ts 禁止直接导入 matchInTurn，须经带审计的 readPersonMatch
	const searchRpc = "src/surfaces/rpc/search-functions.ts";
	const searchSource = sourceFileOf(searchRpc);
	let importsReadPersonMatch = false;
	const searchViolations: string[] = [];
	const scanSearchRpc = (node: ts.Node) => {
		if (
			ts.isImportDeclaration(node) &&
			ts.isStringLiteral(node.moduleSpecifier)
		) {
			const resolved = resolveSpec(searchRpc, node.moduleSpecifier.text);
			const bindings = node.importClause?.namedBindings;
			if (bindings && ts.isNamedImports(bindings)) {
				for (const el of bindings.elements) {
					const name = el.propertyName?.text ?? el.name.text;
					if (name === "matchInTurn")
						searchViolations.push(`直接导入 matchInTurn（${resolved ?? ""}）`);
					if (
						name === "readPersonMatch" &&
						resolved === "src/capabilities/search/turns.ts"
					)
						importsReadPersonMatch = true;
				}
			}
		}
		ts.forEachChild(node, scanSearchRpc);
	};
	scanSearchRpc(searchSource);
	assert.deepEqual(searchViolations, []);
	assert.ok(
		importsReadPersonMatch,
		"search-functions.ts 应经 readPersonMatch 读取",
	);
});
