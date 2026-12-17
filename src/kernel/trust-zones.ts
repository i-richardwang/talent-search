/** 按可接触数据从窄到宽排列，zoneAllows 依赖此序。 */
export const TRUST_ZONES = ["blind", "workspace", "offline-pii"] as const;

export type TrustZone = (typeof TRUST_ZONES)[number];

export function zoneAllows(caller: TrustZone, required: TrustZone): boolean {
	return TRUST_ZONES.indexOf(caller) >= TRUST_ZONES.indexOf(required);
}

export class TrustZoneViolation extends Error {
	override name = "TrustZoneViolation";
}

type ZoneRule = {
	label: string;
	carries: string;
	borrows: boolean;
};

export const TRUST_ZONE_RULES: Record<TrustZone, ZoneRule> = {
	blind: {
		label: "脱敏检索与解析",
		carries: "经历原文、岗位与目录统计，不含姓名、工号与联系方式",
		borrows: false,
	},
	workspace: {
		label: "工作台协作",
		carries: "当前账号可见的姓名、联系纪要与清单",
		borrows: true,
	},
	"offline-pii": {
		label: "离线简历解析",
		carries: "含姓名与联系方式的简历整页文字与图像",
		borrows: false,
	},
};
