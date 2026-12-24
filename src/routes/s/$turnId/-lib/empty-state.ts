import type { EmptyReason, Overflow, Unmet } from "#/kernel/search/empty";
import {
	labelsInSentence,
	matchesAnywhere,
	type QueryCondition,
	withOff,
	withStrongRoutes,
} from "#/kernel/search/query";
import type { Composer } from "../../../-components/mode-select";
import { CLEARED_FILTERS, type View } from "./view-params";

type EmptyAct = { kind: "act"; label: string; onClick: () => unknown };

export type EmptyNext = EmptyAct | { kind: "say"; example?: string };

/** 名单上没有人，或人太多列不出来。 */
export type NoListReason = EmptyReason | Overflow;

type EmptyCopy = {
	title: string;
	hint: string;
	next: EmptyNext | null;
	/** 与 next 并列的另一个去处。 */
	also?: EmptyNext;
};

type Handlers = {
	/** 在这里改需求靠说一句话，还是靠填关键词。 */
	composer: Composer;
	conditions: readonly QueryCondition[];
	onChange: (next: Partial<View>) => void;
	onReviseQuery: (next: QueryCondition[]) => unknown;
	onSay?: (text: string) => unknown;
	/** 接着核验下一批人；现在不能核验时不传。 */
	onVerifyMore?: () => unknown;
};

/** 表头与没有人时的画面用同一套说法。 */
export const VERIFY_MORE = "接着看";
export const VERIFY_RETRY = "重试未完成";
export const excludedLabel = (n: number) => `查看 ${n.toLocaleString()} 人不符`;

const say = (example?: string): EmptyNext => ({ kind: "say", example });

const byKeyword = (h: Handlers) => h.composer === "keyword";

const quoted = (conditions: readonly QueryCondition[]) =>
	conditions.map((c) => `「${c.label}」`).join("");

const COPY: {
	[K in NoListReason["kind"]]: (
		reason: Extract<NoListReason, { kind: K }>,
		h: Handlers,
	) => EmptyCopy;
} = {
	overflowEvidence: (reason, h) => {
		const wide = new Set(reason.conditions.map((c) => c.id));
		const rest = h.conditions.filter((c) => !c.off && !wide.has(c.id));
		const title = `${quoted(reason.conditions)}太常见，找到的人太多`;
		const specific = byKeyword(h)
			? "再加一个更具体的词，比如具体的业务或技术。"
			: "换一个更具体的说法，比如做过哪类项目、负责哪块业务。";
		const otherwise: EmptyNext =
			rest.length > 0
				? {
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
					}
				: say("说得具体一些，比如：做过哪类项目、负责哪块业务");
		const narrowable = new Set(
			reason.conditions.filter(matchesAnywhere).map((c) => c.id),
		);
		if (narrowable.size > 0)
			return {
				title,
				hint: `简历里顺带提到的也算在内。可以只看写在岗位、任职与技能上的，${rest.length > 0 ? "或者去掉后按其余的条件找。" : `或者${specific}`}`,
				next: {
					kind: "act",
					label: "只看写在岗位、任职与技能上的",
					onClick: () =>
						h.onReviseQuery(
							h.conditions.map((c) =>
								narrowable.has(c.id) ? withStrongRoutes(c) : c,
							),
						),
				},
				also: otherwise,
			};
		return {
			title,
			hint:
				rest.length > 0
					? "去掉后按其余的条件找，或者换一个更具体的说法。"
					: specific,
			next: otherwise,
		};
	},
	overflowPopulation: (_reason, h) => ({
		title: "找到的人太多，列不出来",
		hint: byKeyword(h)
			? "再填一个经历或技能，范围就能缩小。"
			: "再补充一句要找什么样的人，比如做过什么工作。",
		next: say("再补充一句，比如：做过招聘的"),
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
	allLegacy: (_reason, h) => {
		const title = "旧条件已停用";
		const { onSay } = h;
		if (byKeyword(h) || !onSay)
			return {
				title,
				hint: byKeyword(h)
					? "在上方重新填一遍要找的经历或技能。"
					: "重新说说要找什么样的人。",
				next: say("比如：做过线下渠道运营、带过团队的人"),
			};
		return {
			title,
			hint: "可以按这些条件的名称重新整理一遍，也可以直接说说要找什么样的人。",
			next: {
				kind: "act",
				label: "重新整理条件",
				onClick: () =>
					onSay(
						`把停用的旧条件重新整理一遍：${labelsInSentence(h.conditions)}`,
					),
			},
		};
	},
	disabledConditions: (reason, h) => {
		const gone = new Set(reason.ids);
		const unavailable = h.conditions.filter((c) => gone.has(c.id));
		const title = `${quoted(unavailable)}现在不能用来找人`;
		if (!h.conditions.some((c) => !c.off && !gone.has(c.id)))
			return {
				title,
				hint: "这类信息没有开放，换个说法说说要找什么样的人。",
				next: say("比如：做过线下渠道运营、带过团队的人"),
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
	noConditions: (_reason, h) => ({
		title: "当前没有搜索条件",
		hint: byKeyword(h)
			? "在上方填一个经历或技能，比如：推荐算法。"
			: "在对话里说说要找的人做过什么工作。",
		next: say("比如：做过线下渠道运营、带过团队的人"),
	}),
	filtered: (_reason, h) => ({
		title: "筛选后一个人也没有",
		hint: "名单上的人都不在当前筛选里。",
		next: {
			kind: "act",
			label: "清除筛选",
			onClick: () => h.onChange(CLEARED_FILTERS),
		},
	}),
	allExcluded: ({ excluded, remaining }, h) => {
		const copy = {
			title: `核验过的 ${excluded.toLocaleString()} 人都不符合`,
			also: {
				kind: "act" as const,
				label: excludedLabel(excluded),
				onClick: () => h.onChange({ excluded: true }),
			},
		};
		if (remaining > 0 && h.onVerifyMore)
			return {
				...copy,
				hint: `还有 ${remaining.toLocaleString()} 人没看，可以接着看，或者把要求说得宽一点。`,
				next: {
					kind: "act",
					label: VERIFY_MORE,
					onClick: h.onVerifyMore,
				},
			};
		return {
			...copy,
			hint: "可以看看他们差在哪里，再把要求说得宽一点。",
			next: say("换个说法，或把要求说得宽一点"),
		};
	},
	unmet: (reason, h) => unmet(reason, h),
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
		const title = `没有人同时符合：${named}`;
		const { onSay } = h;
		if (!onSay)
			return {
				title,
				hint: "去掉其中一项，范围就能扩大。",
				next: null,
			};
		// 「符合其中一项」须由 AI 重写为单条或条件；仅改为加分不会缩小候选集
		return {
			title,
			hint: "可以先看只符合其中一项的人，或者在对话里换个说法再找。",
			next: {
				kind: "act",
				label: "符合其中一项就行",
				onClick: () =>
					onSay(`不用同时符合，${labelsInSentence(musts)}符合其中一项就行`),
			},
		};
	}
	return {
		title: musts[0]
			? `符合「${musts[0].label}」的人都被排除了`
			: "人才库里的人都被排除了",
		hint: "可以把要排除的说得窄一点，或者换个说法。",
		next: say("换个说法，或把要排除的说得窄一点"),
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
		next: say(`换个说法，或把${label}说得宽一点`),
	};
}

export function emptyState(
	reason: NoListReason,
	handlers: Handlers,
): EmptyCopy {
	// TS 无法关联索引查表后的联合分支参数类型，此处做收窄断言
	const copy = COPY[reason.kind] as (r: NoListReason, h: Handlers) => EmptyCopy;
	return copy(reason, handlers);
}
