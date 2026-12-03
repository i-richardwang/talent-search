/**
 * 并列的几样拼成一行，空的不占位。` · ` 是全站唯一的并列分隔符，不在各处另挑符号。
 */
export function dots(...parts: (string | null | undefined)[]) {
	return parts.filter(Boolean).join(" · ");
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

/**
 * 履历上的时长，按月数写：「8 个月」「2 年 3 个月」。一次运行或等待用了多久是 `elapsed`。
 */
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

const CLOCK = [
	["天", 86_400],
	["小时", 3_600],
	["分", 60],
	["秒", 1],
] as const;

/**
 * 一次运行或等待用了多久，按秒数写：「42 秒」「1 分 12 秒」「1 小时 23 分」「1 天 2 小时 5 分」。
 * 一小时以内到秒，以上到分，为零的单位不写；只有一个单位时写全称（「1 分钟」「2 小时」）。
 * 履历上按月数算的时长是 `duration`。
 */
export function elapsed(seconds: number): string {
	let rest = Math.max(0, seconds);
	const units = rest < 3_600 ? CLOCK : CLOCK.slice(0, -1);
	const parts = units.flatMap(([unit, size]) => {
		const value = Math.floor(rest / size);
		rest -= value * size;
		return value > 0 ? [[value, unit] as const] : [];
	});
	const [first, ...more] = parts;
	if (!first) return "0 秒";
	if (!more.length) {
		const [value, unit] = first;
		return `${value} ${unit === "分" ? "分钟" : unit}`;
	}
	return parts.map(([value, unit]) => `${value} ${unit}`).join(" ");
}

export function integer(n: number) {
	return n.toLocaleString("en-US");
}
