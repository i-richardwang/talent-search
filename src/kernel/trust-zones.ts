/**
 * 模型调用按可接触的数据划分为三个信任区，每个模型档位只属于一个区，跨区只能经能力层显式传递脱敏后的输入。
 * - blind：查询理解、经历判定、匹配评分、经历解析、词表整理与嵌入，请求不含姓名、工号与联系方式；
 * - workspace：站内整理助手与联系纪要草稿，可见当前账号范围内的姓名、联系纪要与清单；
 * - offline-pii：PDF 简历视觉解析，接收含姓名与联系方式的整页文字与图像，只能发往独立的离线端点。
 */
export const TRUST_ZONES = ["blind", "workspace", "offline-pii"] as const;

export type TrustZone = (typeof TRUST_ZONES)[number];

/** 区域按可接触的数据从少到多排列：能承接多的区域也能承接少的，反过来不行。 */
export function zoneAllows(caller: TrustZone, required: TrustZone): boolean {
	return TRUST_ZONES.indexOf(caller) >= TRUST_ZONES.indexOf(required);
}

export class TrustZoneViolation extends Error {
	override name = "TrustZoneViolation";
}

type ZoneRule = {
	label: string;
	/** 请求允许携带的个人数据。 */
	carries: string;
	/** 端点未配置时能否借用别区的端点。 */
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
