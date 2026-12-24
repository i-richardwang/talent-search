import type { Engagement } from "#/kernel/engagement";
import {
	type DictionaryRoute,
	type RegisteredFields,
	registeredTexts,
} from "#/kernel/experience";
import type { Extraction } from "./extract";

export type RouteSource = RegisteredFields & { unemployed: boolean };

export type Phrasing = {
	route: DictionaryRoute;
	text: string;
	engagement: Engagement | null;
};

const ROLE_SEPARATOR = "｜";

/** 登记的短文字永远都在，不看解析到哪一步。 */
export function registeredPhrases(s: RouteSource): Phrasing[] {
	if (s.unemployed) return [];
	const { department, company, sequence, title } = registeredTexts(s);
	const texts: [DictionaryRoute, string][] =
		s.kind === "internal"
			? [
					["role", [sequence, title].filter(Boolean).join(ROLE_SEPARATOR)],
					["department", department],
				]
			: [
					["title", title],
					["company", company],
				];
	return texts.flatMap(([route, text]) =>
		text ? [{ route, text, engagement: null }] : [],
	);
}

/** 解析成功时叠加的技能。 */
export function skillPhrases({ items }: Extraction): Phrasing[] {
	return items.map(({ text, engagement }) => ({
		route: "skill",
		text,
		engagement,
	}));
}
