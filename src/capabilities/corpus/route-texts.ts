import type { Engagement } from "#/kernel/engagement";
import type { Route } from "#/platform/db/schema";
import type { Extraction } from "./extract";

export type RouteSource = {
	kind: "internal" | "external";
	unemployed: boolean;
	title: string;
	seqL1: string;
	seqL2: string;
	seqL3: string;
	description: string;
};

export type Phrasing = {
	route: Route;
	text: string;
	engagement: Engagement | null;
};

/** 不含公司/部门名，避免将所在组织误判为个人能力；extraction 为 null 时回退原文。 */
export function phrasesOf(
	s: RouteSource,
	extraction: Extraction | null,
): Phrasing[] {
	if (s.unemployed) return [];
	const registered: Phrasing[] =
		s.kind === "internal"
			? [{ route: "role", text: roleText(s), engagement: null }]
			: [{ route: "title", text: s.title, engagement: null }];
	const claimed: Phrasing[] = extraction
		? extraction.items.map(({ text, engagement }) => ({
				route: "skill" as const,
				text,
				engagement,
			}))
		: [{ route: "description", text: s.description, engagement: null }];
	return [...registered, ...claimed].filter((p) => p.text);
}

const ROLE_SEPARATOR = "｜";

function roleText(s: RouteSource): string {
	return [[s.seqL1, s.seqL2, s.seqL3].filter(Boolean).join(" · "), s.title]
		.filter(Boolean)
		.join(ROLE_SEPARATOR);
}
