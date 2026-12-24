import { z } from "zod";

export const queuePosition = z.int().nonnegative();
export const queueHash = z.string().min(1).max(64);

export type QueueSelection =
	| { mode: "frontier" | "more"; after?: never; queueHash?: never }
	| { mode: "more"; after: number; queueHash: string };
