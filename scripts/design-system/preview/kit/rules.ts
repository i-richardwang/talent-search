export interface PageRules {
	usage: string;
	notes: string[];
}

export const RULES_HEADINGS = { notes: "要点", usage: "写法" } as const;

function fence(code: string) {
	const longest = Math.max(
		0,
		...(code.match(/`+/g) ?? []).map((run) => run.length),
	);
	return "`".repeat(Math.max(3, longest + 1));
}

export function rulesMarkdown({
	name,
	rules,
	source,
	title,
}: {
	name?: string;
	rules: PageRules;
	source: readonly string[];
	title: string;
}) {
	const marks = fence(rules.usage);
	return [
		`# ${name ? `${title} ${name}` : title}`,
		"",
		`源文件：${source.map((file) => `\`${file}\``).join("、")}`,
		"",
		`## ${RULES_HEADINGS.usage}`,
		"",
		`${marks}tsx`,
		rules.usage,
		marks,
		"",
		`## ${RULES_HEADINGS.notes}`,
		"",
		...rules.notes.map((note) => `- ${note}`),
		"",
	].join("\n");
}
