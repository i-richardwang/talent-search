/**
 * 图标的尺寸在组件库以外只写档位或者不写：`components/ui/` 里的组件照 LobeHub 原版给像素，
 * 产品代码给 `Icon`（以及名字以 Icon 结尾、把尺寸交给图标的组件）传的 `size` 只能是档名
 * 字面量，不写就跟着那一行的字号走。按语法树找，不按字符串猜。
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import ts from "typescript";

const SRC = resolve(import.meta.dirname, "../src");

/** 一个文件里图标元素上不是档名字面量的 `size`，写成「行号 原文」。 */
function pixelSizes(file: string, text: string): string[] {
	const source = ts.createSourceFile(
		file,
		text,
		ts.ScriptTarget.Latest,
		true,
		ts.ScriptKind.TSX,
	);
	const found: string[] = [];
	const visit = (node: ts.Node) => {
		if (
			(ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) &&
			/Icon$/.test(node.tagName.getText(source))
		) {
			for (const attribute of node.attributes.properties) {
				if (
					!ts.isJsxAttribute(attribute) ||
					attribute.name.getText(source) !== "size" ||
					(attribute.initializer && ts.isStringLiteral(attribute.initializer))
				)
					continue;
				const { line } = source.getLineAndCharacterOfPosition(
					attribute.getStart(source),
				);
				found.push(`${line + 1} ${attribute.getText(source)}`);
			}
		}
		ts.forEachChild(node, visit);
	};
	visit(source);
	return found;
}

test("组件库以外的图标不传像素", () => {
	const offenders: string[] = [];
	for (const file of readdirSync(SRC, { recursive: true })) {
		if (typeof file !== "string" || !file.endsWith(".tsx")) continue;
		if (file.startsWith("components/ui/")) continue;
		for (const hit of pixelSizes(
			file,
			readFileSync(resolve(SRC, file), "utf8"),
		))
			offenders.push(`src/${file}:${hit}`);
	}
	assert.deepEqual(offenders, []);
});

test("扫得出数字、对象和表达式，档名和不写都放过", () => {
	const sample = [
		"<Icon icon={A} size={14} />",
		'<StatusIcon size={16} tone="error" />',
		'<Icon icon={A} size={{ size: "0.95em" }} />',
		"<Icon icon={A} size={big ? 20 : 14} />",
		'<Icon icon={A} size="small" />',
		"<Icon icon={A} />",
		'<ActionIcon icon={A} size="header" />',
		"<Checkbox size={14} />",
	].join("\n");
	assert.deepEqual(
		pixelSizes("sample.tsx", sample).map((hit) => hit.split(" ")[0]),
		["1", "2", "3", "4"],
	);
});
