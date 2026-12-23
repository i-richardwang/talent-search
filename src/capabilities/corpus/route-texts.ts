import type { Engagement } from "#/kernel/engagement";
import {
	type RegisteredFields,
	type Route,
	registeredTexts,
} from "#/kernel/experience";
import type { Extraction } from "./extract";

export type RouteSource = RegisteredFields & { unemployed: boolean };

export type Phrasing = {
	route: Route;
	text: string;
	engagement: Engagement | null;
};

/** 登记的文字永远都在，不看解析到哪一步；抽取的技能只在有结果时叠加上去。 */
export function phrasesOf(
	s: RouteSource,
	extraction: Extraction | null,
): Phrasing[] {
	if (s.unemployed) return [];
	const { department, company, sequence, title, description } =
		registeredTexts(s);
	const registered: Partial<Record<Route, string>> =
		s.kind === "internal"
			? {
					role: [sequence, title].filter(Boolean).join(ROLE_SEPARATOR),
					department,
					description,
				}
			: { title, company, description };
	return [
		...Object.entries(registered).map(([route, text]) => ({
			route: route as Route,
			text,
			engagement: null,
		})),
		...(extraction?.items ?? []).map(({ text, engagement }) => ({
			route: "skill" as const,
			text,
			engagement,
		})),
	].filter((p) => p.text);
}

const ROLE_SEPARATOR = "｜";
