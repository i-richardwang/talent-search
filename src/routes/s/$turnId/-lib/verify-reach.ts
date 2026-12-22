import type { VerifyWindow } from "#/kernel/search/verification";

/** 这一轮看谁：最前的一批、接着往后一批，或只重试上次挑中却没读完的那几位。 */
export type PassSelection =
	| { mode: "frontier" }
	| { mode: "more"; after?: number; queueHash?: string }
	| { mode: "retry"; positions: number[]; queueHash: string };

/**
 * 核验看到了候选人先后里的哪里：接着看从 cursor 往后。
 * unfinished 是发起过、还没确认读完的几批，各记挑中的那几位，互不重叠也不合并；下一次重试最后一批。
 */
export type Reach = {
	queueHash: string;
	cursor: number;
	unfinished: number[][];
};

function without(batches: number[][], done: (at: number) => boolean) {
	return batches
		.map((batch) => batch.filter((at) => !done(at)))
		.filter((batch) => batch.length > 0);
}

/** 一批开始读：先记成没读完，断流、离开页面或读失败时就停在这里，回来还能原样重试。 */
export function began(
	reach: Reach | null,
	{ queueHash, cursor, picked }: VerifyWindow,
	selection: PassSelection,
): Reach {
	// 候选人的先后变了，记下的位置不再指着原来那些人。
	const known = reach?.queueHash === queueHash ? reach : null;
	const retried = selection.mode === "retry" ? selection.positions : null;
	const from = selection.mode === "frontier" ? 0 : (picked[0] ?? cursor);
	// 从 from 到 cursor 都看过一遍，没挑中的就是已经读完的，和挑中的一样不再记在旧的批里。
	const others = without(known?.unfinished ?? [], (at) =>
		retried ? retried.includes(at) : from <= at && at < cursor,
	);
	const batch = picked.length > 0 ? [picked] : [];
	return {
		queueHash,
		cursor:
			selection.mode === "more" ? cursor : Math.max(known?.cursor ?? 0, cursor),
		// 重试的排到最前：它要是又没成，下一次先轮到别的批，不会一直挡着。
		unfinished: retried ? [...batch, ...others] : [...others, ...batch],
	};
}

/** 一批全部读成：不再记着。 */
export function finished(reach: Reach, { picked }: VerifyWindow): Reach {
	const done = new Set(picked);
	return {
		...reach,
		unfinished: without(reach.unfinished, (at) => done.has(at)),
	};
}

export function parseReach(raw: string | null): Reach | null {
	try {
		const reach = raw ? (JSON.parse(raw) as Reach) : null;
		// 旧版页面存下的样子不同，当没有。
		return Array.isArray(reach?.unfinished) ? reach : null;
	} catch {
		return null;
	}
}
