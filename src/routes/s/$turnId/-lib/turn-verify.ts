import {
	createContext,
	useCallback,
	useEffect,
	useEffectEvent,
	useRef,
	useState,
} from "react";
import { toast } from "#/components/ui/toast";
import type { RosterView, SearchFilters } from "#/kernel/search/params";
import type { Listing } from "#/kernel/search/result";
import {
	NOTHING_TO_READ,
	type Standing,
	type VerifyCounts,
	type VerifyProgress,
	type VerifyStreamEvent,
	type VerifyWindow,
} from "#/kernel/search/verification";
import type { QueueSelection } from "#/kernel/search/verification-queue";
import { readEvents } from "../../../-lib/read-events";
import { useTabId } from "../../../-lib/stored";
import { began, finished, parseReach, type Reach } from "./verify-reach";

const REFRESH_MS = 3_000;
const RECHECK_FAILED = "没能重新核验，请重试。";

type VerifyRequest = { turnId: string; filters: SearchFilters } & (
	| QueueSelection
	| { mode: "people"; personIds: string[]; force: true }
);

/** 读完一次核验流；没有走到结尾的一律算没做完。 */
async function streamVerify(
	request: VerifyRequest,
	signal: AbortSignal,
	onProgress: (progress: VerifyProgress & { window?: VerifyWindow }) => void,
): Promise<VerifyCounts> {
	const response = await fetch("/api/search/verify", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(request),
		signal,
	});
	if (response.status !== 200 || !response.body)
		throw new Error("核验没有开始");
	const end: { counts?: VerifyCounts } = {};
	await readEvents<VerifyStreamEvent>(response.body, (event) => {
		if (signal.aborted) return;
		if (event.type === "done") end.counts = event;
		else onProgress(event);
	});
	if (!end.counts) throw new Error("核验中断");
	return end.counts;
}

/** 首次确认与收尾不能等冷却，但仍要排在在途的刷新之后，避免互相打断。 */
function paced() {
	let waiting: ReturnType<typeof setTimeout> | undefined;
	let running: Promise<void> | undefined;
	let pending: (() => Promise<unknown>) | undefined;
	let urgent = false;
	let stopped = false;

	async function drain() {
		while (pending) {
			const refresh = pending;
			pending = undefined;
			urgent = false;
			await refresh().catch(() => {});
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
		request(refresh: () => Promise<unknown>, now: boolean) {
			pending = refresh;
			if (now) {
				urgent = true;
				clearTimeout(waiting);
				waiting = undefined;
			}
			if (!running && !waiting) running = drain();
			return running;
		},
		stop() {
			stopped = true;
			pending = undefined;
			clearTimeout(waiting);
		},
	};
}

type Pass = {
	scope: string;
	selection: QueueSelection;
	running: boolean;
	progress: VerifyProgress | null;
	failed: boolean;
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

const NOBODY: ReadonlySet<string> = new Set();

/** 只重新核验一个人时，进度里报出的去留；还没有结果时为 null。 */
function landed(progress: VerifyProgress | null) {
	if (!progress) return null;
	return progress.excluded > 0
		? "excluded"
		: progress.confirmed > 0
			? "roster"
			: null;
}

/**
 * 一次搜索的经历核验：名单打开后自动核验最可能符合的一批，期间定期重取名单；
 * 更多人由用户要求再看。换搜索、换筛选或离开页面时立即中止，不再调用模型。
 */
export function useTurnVerify({
	turnId,
	listing,
	assessAvailable,
	filters,
	viewing,
	refresh,
	onMoved,
	standing,
}: {
	turnId: string;
	listing: Listing | null;
	assessAvailable: boolean;
	filters: SearchFilters;
	viewing: RosterView;
	/** 重取名单；完成后 listing 已是新的。 */
	refresh: () => Promise<unknown>;
	/** 重新核验让一个人离开了 from 这份名单。 */
	onMoved?: (personId: string, from: RosterView) => void;
	/** 没听到结果就断流时查这个人的实际归属，按真实结论对选中态纠偏。 */
	standing?: (personId: string) => Promise<Standing | null>;
}) {
	const ranked = listing?.order === "evidence" ? listing : null;
	const { excluded, unread, remaining, frontierUnread } =
		ranked ?? NOTHING_TO_READ;
	const available = assessAvailable && Boolean(ranked?.verifiable);
	const due = available && frontierUnread > 0;
	const scope = JSON.stringify([turnId, filters]);
	const [stored, store] = useTabId(`verify:${scope}`);
	const reach = parseReach(stored);
	const unfinished = remaining > 0 ? (reach?.unfinished ?? []) : [];
	const [last, setPass] = useState<Pass | null>(null);
	const [rechecking, setRechecking] = useState(NOBODY);
	const requests = useRef(new Set<AbortController>());
	const activePass = useRef<AbortController | null>(null);
	const list = useRef<ReturnType<typeof paced> | null>(null);
	const timing = useRef<ReturnType<typeof frontierTiming> | null>(null);
	const pass = last?.scope === scope ? last : null;
	// 首屏还没来得及发起时也算在核验，不闪现「没看完」。
	const busy = pass ? pass.running : due;

	const abort = useCallback(() => {
		activePass.current = null;
		timing.current = null;
		list.current?.stop();
		list.current = null;
		for (const request of requests.current) request.abort();
		requests.current.clear();
		setPass((p) => p && { ...p, running: false });
		setRechecking(NOBODY);
	}, []);

	useEffect(() => {
		if (viewing !== "roster") timing.current = null;
		if (listing) timing.current?.rendered(listing);
		if (pass?.running === false) {
			timing.current?.end();
			timing.current = null;
		}
	}, [viewing, listing, pass?.running]);

	function reload(now: boolean) {
		list.current ??= paced();
		return list.current.request(refresh, now);
	}

	async function tracked(
		work: (signal: AbortSignal) => Promise<void>,
		asPass = false,
	) {
		if (asPass && activePass.current) return;
		const request = new AbortController();
		requests.current.add(request);
		if (asPass) activePass.current = request;
		try {
			await work(request.signal);
		} finally {
			requests.current.delete(request);
			if (activePass.current === request) activePass.current = null;
		}
	}

	const run = (selection: QueueSelection) =>
		tracked(async (signal) => {
			timing.current =
				selection.mode === "frontier" && viewing === "roster" && listing
					? frontierTiming(listing.total)
					: null;
			const show = (change: Partial<Pass>) => {
				if (signal.aborted) return;
				setPass({
					scope,
					selection,
					running: true,
					progress: null,
					failed: false,
					...change,
				});
			};
			let firstConfirmation = true;
			let progress: VerifyProgress | null = null;
			let window: VerifyWindow | undefined;
			let at = reach;
			const remember = (next: Reach) => {
				at = next;
				store(JSON.stringify(next));
			};
			let failed = true;
			show({});
			try {
				const counts = await streamVerify(
					{ turnId, filters, ...selection },
					signal,
					(next) => {
						timing.current?.progress(next);
						if (next.window) {
							window = next.window;
							remember(began(at, window, selection));
						}
						if (next.rosterChanged || (progress && next.done > progress.done)) {
							void reload(firstConfirmation && !!next.rosterChanged);
							if (next.rosterChanged) firstConfirmation = false;
						}
						progress = next;
						show({ progress });
					},
				);
				failed = counts.failed > 0;
				if (!failed && at && window) remember(finished(at, window));
			} catch {
				// 断流时已存下的结论仍然有效，由用户重试接着看。
			}
			// 中途断开也要再取一次：断开之前读完的人已经有结论了。
			if (!signal.aborted) await reload(true);
			show({ running: false, progress, failed });
		}, true);

	const reverifyPerson = (personId: string) =>
		tracked(async (signal) => {
			if (rechecking.has(personId)) return;
			setRechecking((ids) => new Set(ids).add(personId));
			let seen: VerifyProgress | null = null;
			let failed = true;
			try {
				const counts = await streamVerify(
					{
						turnId,
						filters,
						mode: "people",
						personIds: [personId],
						force: true,
					},
					signal,
					(progress) => {
						seen = progress;
					},
				);
				failed = counts.failed > 0;
			} catch {
				// 报过结果才断的，结论已经写进去了，照常算读成。
				failed = !landed(seen);
			}
			if (signal.aborted) return;
			let at = landed(seen);
			if (!at && standing) {
				const actual = await standing(personId).catch(() => undefined);
				if (signal.aborted) return;
				if (actual === "confirmed") at = "roster";
				else if (actual === "excluded") at = "excluded";
				else if (actual !== undefined) {
					onMoved?.(personId, "roster");
					onMoved?.(personId, "excluded");
				}
			}
			if (at) onMoved?.(personId, at === "excluded" ? "roster" : "excluded");
			// 没听到结果也可能已经写进去了，一律再取一次。
			await reload(true);
			if (signal.aborted) return;
			setRechecking((ids) => {
				const rest = new Set(ids);
				rest.delete(personId);
				return rest;
			});
			if (failed) toast.error(RECHECK_FAILED);
			else if (at === "excluded" && viewing === "roster")
				toast.success("重新核验后不符，已移出名单。");
			else if (at === "roster" && viewing === "excluded")
				toast.success("重新核验后确认留下，已回到名单。");
		});

	// biome-ignore lint/correctness/useExhaustiveDependencies: scope 一变就中止为旧名单发起的请求
	useEffect(() => abort, [abort, scope]);
	const start = useEffectEvent(() => void run({ mode: "frontier" }));
	// biome-ignore lint/correctness/useExhaustiveDependencies: 换了搜索或筛选要重新发起；同一名单没看完时不自动重来
	useEffect(() => {
		if (due) start();
	}, [due, scope]);

	const candidates = (ranked?.total ?? 0) + excluded + unread;
	const behind = remaining > frontierUnread;
	const retryable = unfinished.reduce((n, batch) => n + batch.length, 0);
	return {
		available,
		busy,
		progress: busy ? (pass?.progress ?? null) : null,
		/** 停下来了却还有人没看成：断流、读失败或被中止。 */
		failed:
			available &&
			!busy &&
			remaining > 0 &&
			(due || retryable > 0 || pass?.failed === true),
		/** 只重试没读完的那些人，不多看别人；没读完的有几批时一次一批。 */
		retry: () => {
			const positions = unfinished.at(-1);
			void run(
				reach && positions
					? { mode: "retry", queueHash: reach.queueHash, positions }
					: due
						? { mode: "frontier" }
						: (pass?.selection ?? { mode: "frontier" }),
			);
		},
		/** 后面还有没看过的人；只剩读不成的人时交给重试。 */
		hasMore:
			available &&
			!busy &&
			behind &&
			((reach?.cursor ?? 0) < candidates || remaining > retryable),
		verifyMore: () =>
			void run({
				mode: "more",
				...(reach && { after: reach.cursor, queueHash: reach.queueHash }),
			}),
		rechecking,
		reverifyPerson: (personId: string) => void reverifyPerson(personId),
		abort,
	};
}

export type TurnVerification = ReturnType<typeof useTurnVerify>;

/** 详情面板里也能要求重新核验正打开着的人。 */
export const VerificationContext = createContext<TurnVerification | undefined>(
	undefined,
);
