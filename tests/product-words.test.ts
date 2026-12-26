import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import ts from "typescript";
import { internalWordsIn } from "#/kernel/internal-words";

const ADMIN = /^src\/routes\/(api\/|tasks|data|terms\/-lib\/rejudge)/;

function sources(dir: string): string[] {
	return readdirSync(dir, { withFileTypes: true, recursive: true })
		.filter((e) => e.isFile() && /\.tsx?$/.test(e.name))
		.map((e) => join(e.parentPath, e.name))
		.filter((path) => !ADMIN.test(path) && !path.includes("components/ui/"));
}

const FILES = [
	...sources("src/routes"),
	...sources("src/components"),
	"src/kernel/search/condition-label.ts",
	"src/kernel/search/fields.ts",
	"src/kernel/search/predicate-explain.ts",
	"src/capabilities/errors.ts",
];

function literals(path: string): string[] {
	const file = ts.createSourceFile(
		path,
		readFileSync(path, "utf8"),
		ts.ScriptTarget.Latest,
		true,
	);
	const found: string[] = [];
	const visit = (node: ts.Node) => {
		if (
			ts.isStringLiteral(node) ||
			ts.isNoSubstitutionTemplateLiteral(node) ||
			ts.isTemplateHead(node) ||
			ts.isTemplateMiddle(node) ||
			ts.isTemplateTail(node)
		)
			found.push(node.text);
		else if (ts.isJsxText(node)) found.push(node.getText());
		ts.forEachChild(node, visit);
	};
	visit(file);
	return found;
}

test("找人界面的文字不含内部用词", () => {
	const hits = FILES.flatMap((path) =>
		literals(path).flatMap((text) =>
			internalWordsIn(text).map((word) => `${path}：「${word}」在「${text}」`),
		),
	);
	assert.deepEqual(hits, []);
});

test("扫得到东西：文件和字面量都不是空的", () => {
	assert.ok(FILES.some((path) => path.endsWith("thread.tsx")));
	assert.ok(
		literals(FILES.find((p) => p.endsWith("thread.tsx")) ?? "").length > 10,
	);
});
