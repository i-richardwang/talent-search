import {
	type Baseline,
	changeCount,
	type Draft,
	draftEntries,
	type TokenValues,
} from "./draft";

export type Sources = Record<string, string>;

export const THEME_SOURCE = "src/styles.css";

/** 与 source-files.ts 中的 import.meta.glob 字面量保持一致。 */
export const TOKEN_SOURCE_PATTERNS = [
	THEME_SOURCE,
	"src/components/ui/*.css",
] as const;

interface Block {
	selector: string;
	open: number;
	close: number;
}

interface Declaration {
	block: Block;
	key: string;
	value: string;
	start: number;
	end: number;
}

/** 将注释替换为等长空白，避免误匹配注释内容同时保持字符偏移不变。 */
const blankComments = (css: string) =>
	css.replaceAll(/\/\*[\s\S]*?\*\//g, (comment) =>
		comment.replaceAll(/[^\n]/g, " "),
	);

function blocks(css: string): Block[] {
	const clean = blankComments(css);
	const found: Block[] = [];
	let depth = 0;
	let open = 0;
	for (let index = 0; index < clean.length; index++) {
		const char = clean[index];
		if (char === "{") {
			if (depth === 0) open = index;
			depth++;
		} else if (char === "}") {
			depth--;
			if (depth !== 0) continue;
			const selector = clean
				.slice(clean.lastIndexOf("}", open) + 1, open)
				.replace(/^[\s\S]*;/, "")
				.trim();
			found.push({ close: index, open, selector });
		}
	}
	return found;
}

function declarations(css: string): Declaration[] {
	const clean = blankComments(css);
	return blocks(css).flatMap((block) =>
		[
			...clean
				.slice(block.open + 1, block.close)
				.matchAll(/(--[\w-]+)(\s*:\s*)([^;]+);/g),
		].flatMap((match) => {
			const [, key = "", separator = "", raw = ""] = match;
			if (key.endsWith("-*")) return [];
			const value = raw.trim();
			const start =
				block.open + 1 + (match.index ?? 0) + key.length + separator.length;
			return [{ block, end: start + value.length, key, start, value }];
		}),
	);
}

const LIGHT_BLOCK = /^(@theme\b[^{]*|:root)$/;
const DARK_BLOCK = ".dark";

export function declaredTokens(sources: string[]): Baseline {
	const light: TokenValues = {};
	const dark: TokenValues = {};
	for (const { block, key, value } of sources.flatMap(declarations)) {
		if (LIGHT_BLOCK.test(block.selector)) light[key] = value;
		else if (block.selector === DARK_BLOCK) dark[key] = value;
	}
	return { dark, light };
}

export function readSource(sources: string[]): Baseline {
	const { dark, light } = declaredTokens(sources);
	return { dark: { ...light, ...dark }, light };
}

const block = (selector: string, values: TokenValues) => {
	const entries = Object.entries(values).sort(([a], [b]) => a.localeCompare(b));
	return entries.length === 0
		? ""
		: `${selector} {\n${entries.map(([key, value]) => `\t${key}: ${value};`).join("\n")}\n}`;
};

/** 预览覆盖样式：用 :root:not(.dark) 与 :root.dark 提高选择器特异性，以覆盖源文件的 :root 与 .dark。 */
export function previewCss(draft: Draft): string {
	return [
		block(":root", draft.shared),
		block(":root:not(.dark)", draft.light),
		block(":root.dark", draft.dark),
	]
		.filter(Boolean)
		.join("\n");
}

export interface Placement {
	file: string;
	selector: string;
	key: string;
	value: string;
	declaration?: Declaration;
}

export function placements(draft: Draft, sources: Sources): Placement[] {
	const found = Object.entries(sources).flatMap(([file, css]) =>
		declarations(css).map((declaration) => ({ declaration, file })),
	);
	return draftEntries(draft).flatMap(({ key, scope, value }): Placement[] => {
		if (scope === "dark") {
			const declaration = found.find(
				(item) =>
					item.file === THEME_SOURCE &&
					item.declaration.key === key &&
					item.declaration.block.selector === DARK_BLOCK,
			)?.declaration;
			return [
				{ declaration, file: THEME_SOURCE, key, selector: DARK_BLOCK, value },
			];
		}
		const home = found.find(
			(item) =>
				item.declaration.key === key &&
				LIGHT_BLOCK.test(item.declaration.block.selector),
		);
		return home
			? [
					{
						declaration: home.declaration,
						file: home.file,
						key,
						selector: home.declaration.block.selector,
						value,
					},
				]
			: [];
	});
}

export function exportCss(draft: Draft, sources: Sources): string {
	if (changeCount(draft) === 0) return "/* 没有修改 */\n";
	const sections = new Map<
		string,
		{ file: string; selector: string; values: TokenValues }
	>();
	for (const { file, key, selector, value } of placements(draft, sources)) {
		const id = `${file} ${selector}`;
		const section = sections.get(id) ?? { file, selector, values: {} };
		section.values[key] = value;
		sections.set(id, section);
	}
	return `${[...sections.values()]
		.map(
			({ file, selector, values }) =>
				`/* 合进 ${file} 的 \`${selector}\` */\n${block(selector, values)}`,
		)
		.join("\n\n")}\n`;
}

export function applyDraft(draft: Draft, sources: Sources): Sources {
	const edits = new Map<string, { at: number; end: number; text: string }[]>();
	for (const { declaration, file, key, value } of placements(draft, sources)) {
		const css = sources[file] ?? "";
		const edit = declaration
			? { at: declaration.start, end: declaration.end, text: value }
			: (() => {
					const dark = blocks(css).find(
						({ selector }) => selector === DARK_BLOCK,
					);
					if (!dark) throw new Error(`${file} 里没有 ${DARK_BLOCK} 块`);
					const at = css.lastIndexOf("\n", dark.close) + 1;
					return { at, end: at, text: `\t${key}: ${value};\n` };
				})();
		edits.set(file, [...(edits.get(file) ?? []), edit]);
	}
	return Object.fromEntries(
		[...edits].map(([file, list]) => [
			file,
			list
				.sort((a, b) => b.at - a.at)
				.reduce(
					(css, { at, end, text }) => css.slice(0, at) + text + css.slice(end),
					sources[file] ?? "",
				),
		]),
	);
}
