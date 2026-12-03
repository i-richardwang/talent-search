import { dots } from "./format";

/**
 * 人的几种状态在界面上的名字和写法。表头、筛选的维度名、详情的属性名和导出的列名都从这里取，
 * 画法在 `components/person-status.tsx`。
 */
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

/** 没有约下次跟进：名单那一格和「下次跟进」筛选里的同一个词。 */
export const NO_FOLLOW_UP = "未约";

/**
 * 一个人的任职字段：名单、快查、详情和导出都从服务端拿这一套、同样的名字（取法在
 * `db/person-role.ts`），由 `roleOf` 按人才类型取用。
 */
export type PersonRole = {
	talentType: string;
	curDept: string;
	curTitle: string;
	curLevel: string;
	recentCompany: string;
	recentTitle: string;
};

/**
 * 这个人的任职：外部候选人是最近一份工作的公司和岗位，员工是现任的部门、岗位和职级。
 * 一种身份没有的项空着，不拿另一种身份的补。
 */
export function roleOf(person: PersonRole) {
	return person.talentType === "外部候选人"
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

/**
 * 这个人现在在哪做什么：外部候选人「公司 · 岗位」，员工「部门 · 岗位 · 职级」。
 * 名单名字下面那一行、搜索结果、看板卡片、快速查找和详情概要的第一行都是这一句。
 */
export function roleLine(person: PersonRole) {
	const { company, dept, title, level } = roleOf(person);
	return dots(company, dept, title, level);
}

/** 还没联系过、联系过但没问出意向：这两种不是意向本身，画得比意向轻。 */
export const INTENT_UNKNOWN = ["未触达", "已联系未明确"] as const;

/** 求职意向只属于外部候选人；员工和还没有任何联系记录推出的值都返回 null。 */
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

/** 两个 `YYYY-MM-DD` 之间差几天，`date` 在 `today` 之后为正。 */
export function daysFrom(date: string, today: string) {
	return Math.round(dayNumber(date) - dayNumber(today));
}

/** 日期写成「今天」「明天」「昨天」「12月8日」，不在今年的带上年份。 */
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

/** 下次跟进：逾期写「逾期 N 天」，其余同 `dayLabel`。 */
export function followUpLabel(date: string, today: string) {
	const diff = daysFrom(date, today);
	return diff < 0 ? `逾期 ${-diff} 天` : dayLabel(date, today);
}

/** 别人在保护期内跟进这个人：登记联系、改意向和接手前提醒一次。 */
export function othersProtected(
	owner: { id: string | null; activeProtection: boolean },
	viewerId: string | null,
) {
	return owner.id !== null && owner.id !== viewerId && owner.activeProtection;
}

/** `othersProtected` 时说的那一句。 */
export function protectedNotice(ownerName: string) {
	return `${ownerName} 近期在跟进`;
}

/** 跟进人：当前账号写「我」，没有人写「未分配」，其余写人名。 */
export function ownerLabel(
	owner: { id: string | null | undefined; name: string | null | undefined },
	viewerId: string | null | undefined,
) {
	if (!owner.id) return "未分配";
	if (viewerId && owner.id === viewerId) return "我";
	return owner.name || "未分配";
}
