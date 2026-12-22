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
import type { SearchOutcome } from "#/kernel/search/result";
import {
	NOTHING_TO_READ,
	type VerifyCounts,
	type VerifyProgress,
	type VerifyStreamEvent,
	type VerifyWindow,
} from "#/kernel/search/verification";
import { readEvents } from "../../../-lib/read-events";
import { useTabId } from "../../../-lib/stored";
import {
	began,
	finished,
	type PassSelection,
	parseReach,
	type Reach,
} from "./verify-reach";

const REFRESH_MS = 3_000;
const RECHECK_FAILED = "没能重新核验，请重试。";

type VerifyRequest = { turnId: string; filters: SearchFilters } & (
	| PassSelection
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

/** 隔几秒才重取一次名单；上一次还没取完时不叠加，免得互相打断谁也取不完。 */
function paced(refresh: () => Promise<unknown>) {
	let waiting: ReturnType<typeof setTimeout> | undefined;
	let running = false;
	let again = false;
	let stopped = false;
	async function run() {
		running = true;
		again = false;
		await refresh().catch(() => {});
		running = false;
		if (stopped) return;
		waiting = setTimeout(() => {
			waiting = undefined;
			if (again) void run();
		}, REFRESH_MS);
	}
	return {
		request() {
			if (running || waiting) again = true;
			else void run();
		},
		stop() {
			stopped = true;
			clearTimeout(waiting);
		},
	};
}

type Pass = {
	scope: string;
	selection: PassSelection;
	running: boolean;
	progress: VerifyProgress | null;
	failed: boolean;
};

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
	outcome,
	assessAvailable,
	filters,
	viewing,
	refresh,
	onMoved,
}: {
	turnId: string;
	outcome: SearchOutcome;
	assessAvailable: boolean;
	filters: SearchFilters;
	viewing: RosterView;
	/** 重取名单；完成后 outcome 已是新的。 */
	refresh: () => Promise<unknown>;
	/** 重新核验让一个人离开了 from 这份名单。 */
	onMoved?: (personId: string, from: RosterView) => void;
}) {
	const { excluded, unread, remaining, frontierUnread } =
		outcome.order === "evidence" ? outcome : NOTHING_TO_READ;
	const available =
		assessAvailable && outcome.order === "evidence" && outcome.verifiable;
	const due = available && frontierUnread > 0;
	const scope = JSON.stringify([turnId, filters]);
	const [stored, store] = useTabId(`verify:${scope}`);
	const reach = parseReach(stored);
	const unfinished = remaining > 0 ? (reach?.unfinished ?? []) : [];
	const [last, setPass] = useState<Pass | null>(null);
	const [rechecking, setRechecking] = useState(NOBODY);
	const requests = useRef(new Set<AbortController>());
	const activePass = useRef<AbortController | null>(null);
	const latestOutcome = useRef(outcome);
	latestOutcome.current = outcome;
	const reconcile = useRef(
		new Map<string, { from: RosterView; before: SearchOutcome }>(),
	);
	const pass = last?.scope === scope ? last : null;
	// 首屏还没来得及发起时也算在核验，不闪现「没看完」。
	const busy = pass ? pass.running : due;

	const abort = useCallback(() => {
		activePass.current = null;
		reconcile.current.clear();
		for (const request of requests.current) request.abort();
		requests.current.clear();
		setPass((p) => p && { ...p, running: false });
		setRechecking(NOBODY);
	}, []);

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

	const run = (selection: PassSelection) =>
		tracked(async (signal) => {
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
			const list = paced(refresh);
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
						if (next.window) {
							window = next.window;
							remember(began(at, window, selection));
						}
						if (progress && next.done > progress.done) list.request();
						progress = next;
						show({ progress });
					},
				);
				failed = counts.failed > 0;
				if (!failed && at && window) remember(finished(at, window));
			} catch {
				// 断流时已存下的结论仍然有效，由用户重试接着看。
			}
			list.stop();
			// 中途断开也要再取一次：断开之前读完的人已经有结论了。
			if (!signal.aborted) await refresh().catch(() => {});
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
			const nowExcluded = landed(seen) === "excluded";
			if (!failed) onMoved?.(personId, nowExcluded ? "roster" : "excluded");
			else
				reconcile.current.set(personId, {
					from: viewing,
					before: latestOutcome.current,
				});
			// 没听到结果也可能已经写进去了，一律再取一次。
			await refresh().catch(() => {
				reconcile.current.delete(personId);
			});
			if (signal.aborted) return;
			setRechecking((ids) => {
				const rest = new Set(ids);
				rest.delete(personId);
				return rest;
			});
			if (failed) toast.error(RECHECK_FAILED);
			else if (nowExcluded && viewing === "roster")
				toast.success("重新核验后不符，已移出名单。");
			else if (!nowExcluded && viewing === "excluded")
				toast.success("重新核验后确认留下，已回到名单。");
		});

	// biome-ignore lint/correctness/useExhaustiveDependencies: scope 一变就中止为旧名单发起的请求
	useEffect(() => abort, [abort, scope]);
	// 没收到结果就断流时，等刷新后的新名单到了再核对：已离开原名单的人不再留在选中里。
	useEffect(() => {
		if (reconcile.current.size === 0) return;
		const shown = new Set(outcome.results.map((r) => r.person.personId));
		for (const [personId, pending] of reconcile.current) {
			if (outcome === pending.before) continue;
			if (pending.from === viewing) {
				if (!shown.has(personId)) onMoved?.(personId, pending.from);
				reconcile.current.delete(personId);
			} else if (shown.has(personId)) {
				onMoved?.(personId, pending.from);
				reconcile.current.delete(personId);
			}
		}
	}, [outcome, viewing, onMoved]);
	const start = useEffectEvent(() => void run({ mode: "frontier" }));
	// biome-ignore lint/correctness/useExhaustiveDependencies: 换了搜索或筛选要重新发起；同一名单没看完时不自动重来
	useEffect(() => {
		if (due) start();
	}, [due, scope]);

	const candidates = outcome.total + excluded + unread;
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
