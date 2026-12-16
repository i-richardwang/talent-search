/** 参与深度枚举，按从深到浅排序；排序、展示及隔档判定均依赖此顺序。 */
export const ENGAGEMENTS = ["主导", "做过", "提到"] as const;

export type Engagement = (typeof ENGAGEMENTS)[number];

export function isEngagement(value: unknown): value is Engagement {
	return ENGAGEMENTS.includes(value as Engagement);
}
