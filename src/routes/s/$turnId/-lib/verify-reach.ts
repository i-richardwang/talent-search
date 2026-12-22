import type { VerifyWindow } from "#/kernel/search/verification";

type Span = { start: number; end: number };

/** 核验看到了候选人先后里的哪里：接着看从 cursor 往后；unfinished 是发起过、还没确认读完的那一截。 */
export type Reach = {
	queueHash: string;
	cursor: number;
	unfinished: Span | null;
};

/** 一截开始读：先记成没读完，断流、离开页面或读失败时就停在这里，回来还能原样重试。 */
export function began(
	reach: Reach | null,
	window: VerifyWindow,
	mode: "frontier" | "more" | "retry",
): Reach {
	const { queueHash, start, end } = window;
	// 候选人的先后变了，记下的位置不再指着原来那些人。
	const known = reach?.queueHash === queueHash ? reach : null;
	const kept = known?.unfinished ?? null;
	return {
		queueHash,
		cursor: mode === "more" ? end : Math.max(known?.cursor ?? 0, end),
		unfinished:
			end <= start
				? kept
				: {
						start: Math.min(kept?.start ?? start, start),
						end: Math.max(kept?.end ?? end, end),
					},
	};
}

/** 一截全部读成：从没读完的那一截里划掉。 */
export function finished(reach: Reach, { start, end }: VerifyWindow): Reach {
	const { unfinished: kept } = reach;
	if (!kept) return reach;
	const unfinished =
		start <= kept.start
			? end >= kept.end
				? null
				: { start: Math.max(end, kept.start), end: kept.end }
			: end >= kept.end
				? { start: kept.start, end: Math.min(start, kept.end) }
				: kept;
	return { ...reach, unfinished };
}

export function parseReach(raw: string | null): Reach | null {
	try {
		return raw ? (JSON.parse(raw) as Reach) : null;
	} catch {
		return null;
	}
}
