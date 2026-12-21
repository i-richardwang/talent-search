import { dots } from "./format";

export const STATUS_FIELD = {
	talentType: "人才类型",
	intent: "求职意向",
	stage: "阶段",
	nextFollowUp: "下次跟进",
	lastTouched: "最近联系",
	owner: "跟进人",
	touchNote: "联系备注",
	memberNote: "清单备注",
	lists: "寻访清单",
} as const;

export const NO_FOLLOW_UP = "未约";

export type PersonRole = {
	talentType: string;
	curDept: string;
	curTitle: string;
	curLevel: string;
	recentCompany: string;
	recentTitle: string;
};

/** 看不到人事资料的在职员工没有任职信息，与外部候选人一样展示最近一段经历。 */
export function roleOf(person: PersonRole) {
	const employed =
		person.talentType !== "外部候选人" &&
		Boolean(person.curDept || person.curTitle || person.curLevel);
	return !employed
		? {
				company: person.recentCompany,
				dept: "",
				title: person.recentTitle,
				level: "",
			}
		: {
				company: "",
				dept: person.curDept,
				title: person.curTitle,
				level: person.curLevel,
			};
}

export function roleLine(person: PersonRole) {
	const { company, dept, title, level } = roleOf(person);
	return dots(company, dept, title, level);
}

export const INTENT_UNKNOWN = ["未触达", "已联系未明确"] as const;

export function intentOf(person: {
	talentType: string;
	touchIntent: string | null | undefined;
}): string | null {
	if (person.talentType !== "外部候选人") return null;
	return person.touchIntent || null;
}

function dayNumber(date: string) {
	const [y = 0, m = 1, d = 1] = date.split("-").map(Number);
	return Date.UTC(y, m - 1, d) / 86_400_000;
}

export function daysFrom(date: string, today: string) {
	return Math.round(dayNumber(date) - dayNumber(today));
}

export function dayLabel(date: string, today: string) {
	const diff = daysFrom(date, today);
	if (diff === 0) return "今天";
	if (diff === 1) return "明天";
	if (diff === -1) return "昨天";
	const [y, m, d] = date.split("-").map(Number);
	const md = `${m}月${d}日`;
	return date.slice(0, 4) === today.slice(0, 4) ? md : `${y}年${md}`;
}

type FollowUpState = "overdue" | "today" | "later";

export function followUpState(date: string, today: string): FollowUpState {
	const diff = daysFrom(date, today);
	return diff < 0 ? "overdue" : diff === 0 ? "today" : "later";
}

export function followUpLabel(date: string, today: string) {
	const diff = daysFrom(date, today);
	return diff < 0 ? `逾期 ${-diff} 天` : dayLabel(date, today);
}

export function othersProtected(
	owner: { id: string | null; activeProtection: boolean },
	viewerId: string | null,
) {
	return owner.id !== null && owner.id !== viewerId && owner.activeProtection;
}

export function protectedNotice(ownerName: string) {
	return `${ownerName} 近期在跟进`;
}

export function ownerLabel(
	owner: { id: string | null | undefined; name: string | null | undefined },
	viewerId: string | null | undefined,
) {
	if (!owner.id) return "未分配";
	if (viewerId && owner.id === viewerId) return "我";
	return owner.name || "未分配";
}
