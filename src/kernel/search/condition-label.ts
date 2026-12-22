import type { Mode } from "./query";

export const NAME_LABEL = {
	company: "公司",
	department: "部门",
	school: "学校",
} as const;

export type NameField = keyof typeof NAME_LABEL;

export const MODE_NAME: Record<Mode, string> = {
	must: "必须",
	boost: "加分",
	exclude: "排除",
};
