import { type CatalogPage, catalog } from "../shared/catalog";
import { COLOR_TOKENS } from "../shared/tokens/registry";

const COLOR_UTILITIES = [
	"accent",
	"bg",
	"border",
	"border-[trblxyse]",
	"caret",
	"decoration",
	"divide",
	"fill",
	"from",
	"inset-ring",
	"outline",
	"placeholder",
	"ring",
	"ring-offset",
	"shadow",
	"stroke",
	"text",
	"to",
	"via",
].join("|");

const literal = (text: string) =>
	text.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** 边界限定前后不能紧邻标识符字符，避免 text-fg 误匹配 text-fg-secondary。 */
const utility = (prefixes: string, name: string) =>
	new RegExp(
		`(?<![\\w-])(?:${prefixes})-${literal(name)}(?:/[\\w.]+)?(?![\\w-])`,
		"g",
	);

function patternsOf(key: string): RegExp[] {
	const direct = new RegExp(`${literal(key)}(?![\\w-])(?!\\s*:)`, "g");
	const [, namespace = "", name = ""] =
		/^--(color|radius|text|container|ease)-(.+?)(?:--line-height)?$/.exec(
			key,
		) ?? [];
	const generated = {
		color: utility(COLOR_UTILITIES, name),
		container: utility("w|min-w|max-w", name),
		ease: utility("ease", name),
		radius: utility("rounded(?:-[setblr]{1,2})?", name),
		text: utility("text", name),
	}[namespace];
	return generated ? [direct, generated] : [direct];
}

interface Usage {
	file: string;
	count: number;
}

export function usagesOf(key: string, files: Record<string, string>): Usage[] {
	const patterns = patternsOf(key);
	return Object.entries(files).flatMap(([file, text]) => {
		const count = patterns.reduce(
			(sum, pattern) => sum + (text.match(pattern)?.length ?? 0),
			0,
		);
		return count > 0 ? [{ count, file }] : [];
	});
}

const pageFiles = (page: CatalogPage): string[] =>
	(page.source ?? []).flatMap((file) =>
		file.startsWith("src/components/ui/")
			? [file, file.replace(/\.tsx$/, ".css")]
			: [file],
	);

export const pagesOfFile = (file: string): CatalogPage[] =>
	catalog.flatMap((module) =>
		module.pages.filter((page) => pageFiles(page).includes(file)),
	);

export function pageColors(
	page: CatalogPage,
	files: Record<string, string>,
): string[] {
	if (!page.source) return [...(page.colors ?? [])];
	const texts = Object.fromEntries(
		pageFiles(page).flatMap((file) => {
			const text = files[file];
			return text === undefined ? [] : [[file, text]];
		}),
	);
	return COLOR_TOKENS.flatMap(([key]) =>
		usagesOf(key, texts).length > 0 ? [key] : [],
	);
}
