import { dots, duration } from "#/lib/format";
import type { Condition, Mode } from "#/search/condition";
import { dimOption, dimText, orAbove } from "#/search/dimensions";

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

export function conditionLabel(condition: Condition): string {
	if (condition.about === "person") {
		if ("atLeast" in condition)
			return dimText(
				condition.field,
				orAbove(condition.field, condition.atLeast),
			);
		const [first] = condition.values;
		return condition.field === "school"
			? dots(NAME_LABEL.school, first)
			: dimText(condition.field, first);
	}
	return dots(
		condition.kind ? dimOption("kind", condition.kind) : null,
		condition.companyTag?.[0],
		condition.company?.[0],
		condition.department?.[0],
		condition.what?.[0],
		condition.minMonths ? `${duration(condition.minMonths)}以上` : null,
	);
}
