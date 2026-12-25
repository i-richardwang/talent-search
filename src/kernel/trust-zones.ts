/** 按可接触数据从窄到宽排列，zoneAllows 依赖此序。 */
export const TRUST_ZONES = ["blind", "workspace", "offline-pii"] as const;

export type TrustZone = (typeof TRUST_ZONES)[number];

export function zoneAllows(caller: TrustZone, required: TrustZone): boolean {
	return TRUST_ZONES.indexOf(caller) >= TRUST_ZONES.indexOf(required);
}

/**
 * 进 blind 的词表与名称列表里，一种写法至少要有这么多位不同的人写过才列出来：
 * 大家都这么写的是公共说法；只有一个人写过的是他自己的文字，可能带着姓名或工号，只计人数。
 */
export const BLIND_MIN_PEOPLE = 2;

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
		carries: "本地遮蔽后的人员引用、联系纪要与清单，可能含未识别的个人信息",
		borrows: true,
	},
	"offline-pii": {
		label: "离线简历解析",
		carries: "含姓名与联系方式的简历整页文字与图像",
		borrows: false,
	},
};
