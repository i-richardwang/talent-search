import {
	useCallback,
	useEffect,
	useEffectEvent,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { z } from "zod";
import type { SearchFilters } from "#/kernel/search/params";
import type { Listing } from "#/kernel/search/result";
import type {
	VerifyProgress,
	VerifyStreamEvent,
	VerifyWindow,
} from "#/kernel/search/verification";
import {
	type QueueSelection,
	queueHash,
	queuePosition,
} from "#/kernel/search/verification-queue";
import { readEvents } from "../../../-lib/read-events";
import { readTab, writeTab } from "../../../-lib/stored";

const REFRESH_MS = 3_000;
const position = z.object({ queueHash, cursor: queuePosition });

function readPosition(raw: string | null) {
	if (!raw) return;
	try {
		return position.safeParse(JSON.parse(raw)).data;
	} catch {
		return;
	}
}

type VerifyRequest = {
	turnId: string;
	filters: SearchFilters;
} & QueueSelection;

async function streamVerify(
	request: VerifyRequest,
	signal: AbortSignal,
	onProgress: (progress: VerifyProgress & { window?: VerifyWindow }) => void,
) {
	const response = await fetch("/api/search/verify", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(request),
		signal,
	});
	if (response.status !== 200 || !response.body)
		throw new Error("核验没有开始");
	let problem: Pass["problem"] = "notStarted";
	await readEvents<VerifyStreamEvent>(response.body, (event) => {
		if (signal.aborted) return;
		if (event.type === "progress") {
			problem = null;
			onProgress(event);
		} else {
			problem = event.verified === 0 && event.failed > 0 ? "noProgress" : null;
		}
	});
	return problem;
}

/** 首位确认跳过冷却。中途的读取允许失败，收尾由调用方单独读取。 */
function previews(refresh: () => Promise<void>) {
	let waiting: ReturnType<typeof setTimeout> | undefined;
	let running: Promise<void> | undefined;
	let pending = false;
	let urgent = false;
	let stopped = false;

	async function drain() {
		while (pending) {
			pending = false;
			urgent = false;
			await refresh();
			if (!urgent) break;
		}
		running = undefined;
		if (stopped) return;
		waiting = setTimeout(() => {
			waiting = undefined;
			if (pending) running = drain();
		}, REFRESH_MS);
	}
	return {
		request(now: boolean) {
			pending = true;
			if (now) {
				urgent = true;
				clearTimeout(waiting);
				waiting = undefined;
			}
			if (!running && !waiting) running = drain();
		},
		stop() {
			stopped = true;
			pending = false;
			clearTimeout(waiting);
			return running;
		},
	};
}

type Pass = {
	scope: string;
	phase: "verify" | "refresh" | "idle";
	progress: VerifyProgress | null;
	problem: "notStarted" | "noProgress" | null;
};

/** 只记本页的耗时，已有名单不能当作本次新确认的人。 */
function frontierTiming(initialTotal: number) {
	const start = performance.now();
	const seen = new Set<string>();
	function once(name: string) {
		if (seen.has(name)) return;
		seen.add(name);
		performance.measure(`verify.${name}`, { start });
	}
	return {
		progress(next: VerifyProgress) {
			once("progress");
			if (next.rosterChanged) once("confirmed");
		},
		rendered(listing: Listing) {
			if (initialTotal !== 0) return;
			if (listing.results.length > 0) once("firstRow");
			if (listing.results.length >= 5) once("fiveRows");
		},
		end: () => once("end"),
	};
}

export function useTurnVerify({
	turnId,
	listing,
	assessAvailable,
	filters,
	stale,
	refresh,
}: {
	turnId: string;
	listing: Listing | null;
	assessAvailable: boolean;
	filters: SearchFilters;
	stale: boolean;
	refresh: (signal: AbortSignal) => Promise<void>;
}) {
	const ranked = listing?.order === "evidence" ? listing : null;
	const available = assessAvailable && Boolean(ranked?.verifiable);
	const due = available && !!ranked?.frontierUnread;
	const scope = JSON.stringify([turnId, filters]);
	const positionKey = `verify:${scope}`;
	const [last, setPass] = useState<Pass | null>(null);
	const active = useRef<AbortController | null>(null);
	const timing = useRef<ReturnType<typeof frontierTiming> | null>(null);
	const pass = last?.scope === scope ? last : null;

	const abort = useCallback(() => {
		timing.current = null;
		active.current?.abort();
		active.current = null;
		setPass((p) => p && { ...p, phase: "idle" });
	}, []);

	useEffect(() => {
		if (listing) timing.current?.rendered(listing);
		if (pass?.phase === "idle") {
			timing.current?.end();
			timing.current = null;
		}
	}, [listing, pass?.phase]);

	async function verify(mode: QueueSelection["mode"], signal: AbortSignal) {
		const list = previews(() => refresh(signal));
		signal.addEventListener("abort", list.stop, { once: true });
		const prior = readPosition(readTab(positionKey));
		const selection: QueueSelection =
			mode === "more" && prior
				? { mode, after: prior.cursor, queueHash: prior.queueHash }
				: { mode };
		if (mode === "frontier" && listing)
			timing.current = frontierTiming(listing.total);
		let firstConfirmation = true;
		let progress: VerifyProgress | null = null;
		try {
			return await streamVerify(
				{ turnId, filters, ...selection },
				signal,
				(next) => {
					timing.current?.progress(next);
					// 自动补读只初始化队列，只有主动续搜才能改变同一队列的位置（包括折返）。
					if (
						next.window &&
						(mode === "more" || prior?.queueHash !== next.window.queueHash)
					)
						writeTab(positionKey, JSON.stringify(next.window));
					if (next.rosterChanged || (progress && next.done > progress.done)) {
						list.request(firstConfirmation && !!next.rosterChanged);
						if (next.rosterChanged) firstConfirmation = false;
					}
					progress = next;
					setPass({ scope, phase: "verify", progress, problem: null });
				},
			);
		} catch {
			return progress ? null : "notStarted";
		} finally {
			await list.stop();
		}
	}

	async function run(mode: QueueSelection["mode"] | "refresh") {
		if (active.current || (mode !== "refresh" && !available)) return;
		const request = new AbortController();
		active.current = request;
		const { signal } = request;
		setPass({
			scope,
			phase: mode === "refresh" ? "refresh" : "verify",
			progress: null,
			problem: null,
		});
		const problem = mode === "refresh" ? null : await verify(mode, signal);
		if (signal.aborted) return;
		await refresh(signal);
		if (signal.aborted) return;
		active.current = null;
		setPass({ scope, phase: "idle", progress: null, problem });
	}

	// biome-ignore lint/correctness/useExhaustiveDependencies: 换搜索或筛选时中止旧请求
	useLayoutEffect(() => abort, [abort, scope]);
	const start = useEffectEvent(() => void run("frontier"));
	// biome-ignore lint/correctness/useExhaustiveDependencies: 不同搜索或筛选各自启动首批核验
	useEffect(() => {
		if (due) start();
	}, [due, scope]);

	return {
		available,
		busy: pass ? pass.phase !== "idle" : due,
		progress: pass?.progress ?? null,
		problem: pass?.problem ?? null,
		verifyMore: () => void run("more"),
		refreshList:
			stale && pass?.phase !== "verify" ? () => void run("refresh") : null,
		abort,
	};
}

export type TurnVerification = ReturnType<typeof useTurnVerify>;
