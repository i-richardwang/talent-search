import { z } from "zod";
import { orgName, orgPathOf } from "./org";

export const PROFILE_VISIBILITIES = ["public", "org"] as const;
export type ProfileVisibility = (typeof PROFILE_VISIBILITIES)[number];

/** 外部资料的可见范围：全公司可见，或仅某个组织（含下级）可见。 */
export type ProfileRange =
	| { visibility: "public"; orgPath: null }
	| { visibility: "org"; orgPath: string };

export const PUBLIC_RANGE: ProfileRange = {
	visibility: "public",
	orgPath: null,
};

export function profileRangeOf(
	visibility: unknown,
	orgPath: unknown,
): ProfileRange {
	const org = typeof orgPath === "string" ? orgPathOf(orgPath) : "";
	if (visibility === "public" || visibility === undefined || visibility === "")
		if (!org) return PUBLIC_RANGE;
		else throw new Error("全公司可见的资料不能指定组织");
	if (visibility !== "org") throw new Error("可见范围只能是全公司或指定组织");
	if (!org) throw new Error("请选择可见组织");
	return { visibility: "org", orgPath: org };
}

export const profileRange = z
	.object({
		visibility: z.enum(PROFILE_VISIBILITIES),
		orgPath: z.string().max(500).nullish(),
	})
	.transform((value, ctx): ProfileRange => {
		try {
			return profileRangeOf(value.visibility, value.orgPath);
		} catch (error) {
			ctx.addIssue({
				code: "custom",
				message: error instanceof Error ? error.message : "可见范围无效",
			});
			return z.NEVER;
		}
	});

/** 仅指定组织可见时返回提示语；全公司可见不额外标注。 */
export function rangeNote(range: {
	visibility: ProfileVisibility;
	orgPath: string | null;
}) {
	return range.visibility === "org" && range.orgPath
		? `仅${orgName(range.orgPath)}可见`
		: null;
}

export function rangeLabel(range: {
	visibility: ProfileVisibility;
	orgPath: string | null;
}) {
	return rangeNote(range) ?? "全公司可见";
}

/** 可见的外部资料全部只限指定组织时，合并各组织为一句提示；有任意全公司可见的资料或没有资料时不标注。 */
export function restrictedRangeNote(
	sources: readonly {
		visibility: ProfileVisibility;
		org_path: string | null;
	}[],
) {
	const orgs = new Set<string>();
	for (const s of sources) {
		if (s.visibility !== "org" || !s.org_path) return null;
		orgs.add(orgName(s.org_path));
	}
	return orgs.size ? `仅${[...orgs].join("、")}可见` : null;
}
