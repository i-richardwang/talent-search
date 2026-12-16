import type { EmptyReason, Unmet } from "#/capabilities/search/empty";
import {
	labelsInSentence,
	type QueryCondition,
	withOff,
} from "#/capabilities/search/query";
import type { SearchMode } from "#/capabilities/search/turn-store";
import { CLEARED_FILTERS, type View } from "./view-params";

export const NARROW = "补充职级、部门等条件可以找得更准。";
export const CONTINUE_LABEL = "继续找";

export type EmptyNext =
	| { kind: "act"; label: string; onClick: () => unknown }
	| { kind: "say"; example?: string };

type EmptyCopy = {
	title: string;
	hint: string;
	next: EmptyNext | null;
};

type Handlers = {
	mode: SearchMode;
	conditions: readonly QueryCondition[];
	onChange: (next: Partial<View>) => void;
	onReviseQuery: (next: QueryCondition[]) => unknown;
	onSay?: (text: string) => unknown;
	onContinue?: () => unknown;
	canSay: boolean;
};

const say = (h: Handlers, example?: string): EmptyNext | null =>
	h.canSay ? { kind: "say", example } : null;

const quoted = (conditions: readonly QueryCondition[]) =>
	conditions.map((c) => `「${c.label}」`).join("");

const COPY: {
	[K in EmptyReason["kind"]]: (
		reason: Extract<EmptyReason, { kind: K }>,
		h: Handlers,
	) => EmptyCopy;
} = {
	overflowEvidence: (reason, h) => {
		const wide = new Set(reason.conditions.map((c) => c.id));
		const rest = h.conditions.filter((c) => !c.off && !wide.has(c.id));
		const excluding = reason.conditions.every((c) => c.mode === "exclude");
		const title = excluding
			? `要排除的${quoted(reason.conditions)}太常见，名单列不出来`
			: `${quoted(reason.conditions)}太常见，找到的人太多`;
		if (h.mode === "keyword")
			return {
				title,
				hint: "换一个更具体的词，比如具体的业务或技术。",
				next: say(h),
			};
		if (rest.length > 0)
			return {
				title,
				hint: excluding
					? "去掉后按其余的条件找，或者把要排除的经历说得更具体。"
					: "去掉后按其余的条件找，或者换一个更具体的说法。",
				next: {
					kind: "act",
					label:
						reason.conditions.length > 1
							? "去掉这几项再找"
							: `去掉${quoted(reason.conditions)}再找`,
					onClick: () =>
						h.onReviseQuery(
							h.conditions.map((c) =>
								wide.has(c.id) ? withOff(c, "user") : c,
							),
						),
				},
			};
		return {
			title,
			hint: "换一个更具体的说法，比如做过哪类项目、负责哪块业务。",
			next: say(h, "说得具体一些，比如：做过哪类项目、负责哪块业务"),
		};
	},
	overflowPopulation: (_reason, h) => ({
		title: "找到的人太多，列不出来",
		hint:
			h.mode === "keyword"
				? "再填一个经历或技能，范围就能缩小。"
				: "再补充一句要找什么样的人，比如做过什么工作。",
		next: say(h, "再补充一句，比如：做过招聘的"),
	}),
	allDisabled: (_reason, h) => ({
		title: "搜索条件都停用了",
		hint: "启用后，会按这些条件重新列出名单。",
		next: {
			kind: "act",
			label: "全部启用",
			onClick: () => h.onReviseQuery(h.conditions.map((c) => withOff(c, null))),
		},
	}),
	disabledConditions: (reason, h) => {
		const gone = new Set(reason.ids);
		const unavailable = h.conditions.filter((c) => gone.has(c.id));
		const title = `${quoted(unavailable)}现在不能用来找人`;
		if (!h.conditions.some((c) => !c.off && !gone.has(c.id)))
			return {
				title,
				hint: "这类信息没有开放，换个说法说说要找什么样的人。",
				next: say(h, "比如：做过线下渠道运营、带过团队的人"),
			};
		return {
			title,
			hint: "这类信息没有开放，去掉后按其余的条件找。",
			next: {
				kind: "act",
				label:
					unavailable.length > 1
						? "去掉这几项再找"
						: `去掉${quoted(unavailable)}再找`,
				onClick: () =>
					h.onReviseQuery(
						h.conditions.map((c) => (gone.has(c.id) ? withOff(c, "user") : c)),
					),
			},
		};
	},
	noConditions: (_reason, h) => {
		if (h.mode === "keyword")
			return {
				title: "还没有填关键词",
				hint: "在上方填一个经历或技能，比如：推荐算法。",
				next: say(h),
			};
		return {
			title: "当前没有搜索条件",
			hint: h.canSay
				? "在对话里说说要找的人做过什么工作。"
				: "可以在对话里查看这次的搜索记录。",
			next: say(h, "比如：做过线下渠道运营、带过团队的人"),
		};
	},
	filtered: (_reason, h) => ({
		title: "筛选后一个人也没有",
		hint: "名单上的人都不在当前筛选里。",
		next: {
			kind: "act",
			label: "清除筛选",
			onClick: () => h.onChange(CLEARED_FILTERS),
		},
	}),
	unmet: (reason, h) => unmet(reason, h),
	incomplete: (reason, h) => ({
		title: reason.above
			? `${reason.above} 及以上没有符合的人`
			: "暂时没有找到符合的人",
		hint: `${reason.above ? "更低职级的还没找完" : "还没找完"}。${NARROW}`,
		next: h.onContinue
			? { kind: "act", label: CONTINUE_LABEL, onClick: h.onContinue }
			: say(h),
	}),
};

function unmet({ nobody }: Unmet, h: Handlers): EmptyCopy {
	const enabled = h.conditions.filter((c) => !c.off);
	const deciding = enabled.filter((c) => c.mode !== "boost");
	const musts = deciding.filter((c) => c.mode === "must");
	if (deciding.length === 0)
		return {
			title: "人才库里还没有人",
			hint: "管理员同步人才数据之后，就可以在这里找人了。",
			next: null,
		};
	const missing = musts.filter((c) => nobody.includes(c.id));
	if (missing.length > 0) return absent(missing, musts, h);
	const named = labelsInSentence(deciding);
	if (musts.length > 1) {
		if (h.mode === "keyword")
			return {
				title: `没有人同时符合：${named}`,
				hint: "没有人的简历同时写到这几个词，去掉一个词可以扩大范围。",
				next: say(h),
			};
		const { onSay } = h;
		// 「符合其中一项」须由 AI 重写为单条或条件；仅改为加分不会缩小候选集
		return {
			title: `没有人同时符合：${named}`,
			hint: "可以先看只符合其中一项的人，或者在对话里换个说法再找。",
			next: onSay
				? {
						kind: "act",
						label: "符合其中一项就行",
						onClick: () =>
							onSay(`不用同时符合，${labelsInSentence(musts)}符合其中一项就行`),
					}
				: null,
		};
	}
	return {
		title: musts[0]
			? `符合「${musts[0].label}」的人都被排除了`
			: "人才库里的人都被排除了",
		hint: "可以把要排除的说得窄一点，或者换个说法。",
		next: say(h, "换个说法，或把要排除的说得窄一点"),
	};
}

function absent(
	missing: readonly QueryCondition[],
	musts: readonly QueryCondition[],
	h: Handlers,
): EmptyCopy {
	const title =
		missing.length > 1
			? `${quoted(missing)}在人才库里都没有符合的人`
			: `人才库里没有符合${quoted(missing)}的人`;
	if (h.mode === "keyword")
		return {
			title,
			hint:
				missing.length > 1
					? "没有简历写到这几个词，去掉它们或者换个说法试试。"
					: "没有简历写到这个词，去掉它或者换个说法试试。",
			next: say(h),
		};
	if (musts.length > missing.length) {
		const gone = new Set(missing.map((c) => c.id));
		return {
			title,
			hint: "去掉后按其余的条件找，或者换个说法。",
			next: {
				kind: "act",
				label:
					missing.length > 1 ? "去掉这几项再找" : `去掉${quoted(missing)}再找`,
				onClick: () =>
					h.onReviseQuery(
						h.conditions.map((c) => (gone.has(c.id) ? withOff(c, "user") : c)),
					),
			},
		};
	}
	const label = missing.length > 1 ? "这几项要求" : quoted(missing);
	return {
		title,
		hint: "可以换个说法，或者把这项要求说得宽一点。",
		next: say(h, `换个说法，或把${label}说得宽一点`),
	};
}

export function emptyState(reason: EmptyReason, handlers: Handlers): EmptyCopy {
	// TS 无法关联索引查表后的联合分支参数类型，此处做收窄断言
	const copy = COPY[reason.kind] as (r: EmptyReason, h: Handlers) => EmptyCopy;
	return copy(reason, handlers);
}
