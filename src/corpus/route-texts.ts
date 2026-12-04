import type { Route } from "#/db/schema";
import type { Engagement } from "#/lib/engagement";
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

const SAMPLE: RouteSource = {
	kind: "internal",
	unemployed: false,
	title: "岗位",
	seqL1: "一级",
	seqL2: "二级",
	seqL3: "三级",
	description: "原文",
};

/** 序列化样例输出作为短语组装指纹，计入 deriveStandard；组装规则变动将触发全量重解析。 */
export const PHRASING = JSON.stringify(
	[
		SAMPLE,
		{ ...SAMPLE, seqL3: "" },
		{ ...SAMPLE, kind: "external" as const },
	].flatMap((s) => [
		phrasesOf(s, null),
		phrasesOf(s, { items: [{ text: "能力", engagement: "主导" }] }),
	]),
);
