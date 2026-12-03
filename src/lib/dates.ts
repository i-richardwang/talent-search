/** 已校验闭区间按含首尾日的天数换算月数；倒置区间拒绝写库。 */
export function durationMonths(start: Date, end: Date): number {
	if (end < start)
		throw new Error(
			`无效日期区间：${start.toISOString()} — ${end.toISOString()}`,
		);
	const days = (end.getTime() - start.getTime()) / 86_400_000;
	const months = Math.round((days + 1) / 30.44);
	return months > 0 ? months : 1;
}

// 保留简历原始粒度。月和年用所在区间边界算时长，展示仍使用原始粒度。
export function dateBoundary(
	value: string,
	edge: "start" | "end",
	asOf: string | null,
) {
	const last = edge === "end";
	const m = /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?$/.exec(value);
	if (!m) throw new Error("日期请填写年、年月或年月日");
	const year = Number(m[1]),
		month = m[2] ? Number(m[2]) : last ? 12 : 1;
	const day = m[3]
		? Number(m[3])
		: last
			? new Date(Date.UTC(year, month, 0)).getUTCDate()
			: 1;
	const at = new Date(Date.UTC(year, month - 1, day));
	if (
		year < 1000 ||
		month < 1 ||
		month > 12 ||
		day < 1 ||
		at.getUTCMonth() !== month - 1
	)
		throw new Error("日期不存在");
	const date = at.toISOString().slice(0, 10);
	if (asOf && date > asOf) {
		if (last && !m[3] && asOf.startsWith(value)) return asOf;
		throw new Error("日期不能在未来");
	}
	return date;
}
