import { calendarAnchors } from "#/kernel/format";

/** 联系纪要草稿与AI 助手共用的中文日期口径，配合 calendarReference 给出的参考日期。 */
export const CALENDAR_RULES =
	"日期一律用 YYYY-MM-DD。一周从周一开始；「下周」指下一个自然周，「下周三」指下一自然周的周三，「下月中旬」取下月 15 日。";

const WEEKDAYS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

/** 今天是周几要明说：只给日期时，「这周五」「上周三」要靠模型自己推算星期，容易差一天。 */
export function calendarReference(today: string) {
	return {
		today,
		weekday: WEEKDAYS[new Date(`${today}T00:00:00Z`).getUTCDay()],
		...calendarAnchors(today),
	};
}
