import { z } from "zod";
import { VERIFY_FRONTIER } from "./verification";

export const queuePosition = z.int().nonnegative();
export const queueHash = z.string().min(1).max(64);
export const retryPositions = z
	.array(queuePosition)
	.min(1)
	.max(VERIFY_FRONTIER)
	.refine((all) => new Set(all).size === all.length);

/** 按候选人先后挑人来看；先后只由检索事实决定，重试与刷新都落在同一批人上。 */
export type QueueSelection =
	/** 排在最前的一批。 */
	| { mode: "frontier" }
	/** 从 after 往后接着看一批；已看完的跳过，读不成的人也不挡住后面的。 */
	| { mode: "more"; after?: number; queueHash?: string }
	/** 只重读上次挑中的那几位里还没看完的，绝不多看别人。 */
	| { mode: "retry"; positions: readonly number[]; queueHash: string };
