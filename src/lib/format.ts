/**
 * 并列的几样拼成一行，空的不占位。` · ` 是全站唯一的并列分隔符，不在各处另挑符号。
 */
export function dots(...parts: (string | null | undefined)[]) {
	return parts.filter(Boolean).join(" · ");
}

export function touchSummary(person: {
	touchIntent: string;
	lastTouchedAt: string | null;
}) {
	return dots(
		person.touchIntent,
		person.lastTouchedAt && `最近联系 ${person.lastTouchedAt}`,
	);
}

export function positionLabel(e: {
	talentType: string;
	recentCompany: string;
	touchIntent: string;
	lastTouchedAt: string | null;
	recentTitle: string;
	curDept: string;
	curTitle: string;
	curLevel: string;
}) {
	if (e.talentType === "外部候选人")
		return dots(e.talentType, e.recentCompany, e.recentTitle, touchSummary(e));
	return dots(e.curDept, e.curTitle, e.curLevel);
}

export function localDate(now: Date) {
	return [
		now.getFullYear(),
		String(now.getMonth() + 1).padStart(2, "0"),
		String(now.getDate()).padStart(2, "0"),
	].join("-");
}

export function period(start: string, end: string | null) {
	return `${start.slice(0, 7)} – ${end ? end.slice(0, 7) : "至今"}`;
}

export function duration(months: number) {
	if (months < 12) return `${months} 个月`;
	const y = Math.floor(months / 12);
	const m = months % 12;
	return m ? `${y} 年 ${m} 个月` : `${y} 年`;
}

/**
 * 证据行右端的时长，折成年、恒定占三个数位槽，好让一列上下比长短：
 * 十年以下留一位小数（`9.5 年`），十年以上取整（`12 年`）。
 */
export function years(months: number) {
	const y = months / 12;
	// 9.95 而不是 10：toFixed 会把 9.96 印成「10.0」，那是第四个槽
	return `${y >= 9.95 ? Math.round(y) : y.toFixed(1)} 年`;
}

export function integer(n: number) {
	return n.toLocaleString("en-US");
}
