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

/** 算出自然周与下月中旬的基准日期（一周从周一开始），供联系纪要与AI 助手共用。 */
export function calendarAnchors(today: string) {
	const base = new Date(`${today}T00:00:00Z`);
	const nextMonday = new Date(base);
	nextMonday.setUTCDate(base.getUTCDate() + 7 - ((base.getUTCDay() + 6) % 7));
	const nextMonthMiddle = new Date(base);
	nextMonthMiddle.setUTCDate(15);
	nextMonthMiddle.setUTCMonth(base.getUTCMonth() + 1);
	return {
		nextMonday: nextMonday.toISOString().slice(0, 10),
		nextMonthMiddle: nextMonthMiddle.toISOString().slice(0, 10),
	};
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

export function years(months: number) {
	const y = months / 12;
	// 阈值为 9.95 而非 10：避免 9.95–9.99 经 toFixed(1) 进位为 "10.0"，保持最多 3 个数位宽度对齐
	return `${y >= 9.95 ? Math.round(y) : y.toFixed(1)} 年`;
}

const CLOCK = [
	["天", 86_400],
	["小时", 3_600],
	["分", 60],
	["秒", 1],
] as const;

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
