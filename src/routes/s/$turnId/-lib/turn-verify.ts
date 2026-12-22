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
import type {
	VerifyCounts,
	VerifyProgress,
	VerifyStreamEvent,
} from "#/kernel/search/verification";
import { readEvents } from "../../../-lib/read-events";

const REFRESH_MS = 3_000;
const RECHECK_FAILED = "没能重新核验，请重试。";

type PassMode = "frontier" | "more";
type VerifyRequest = { turnId: string; filters: SearchFilters } & (
	| { mode: PassMode }
	| { mode: "people"; personIds: string[]; force: true }
);

/** 读完一次核验流；没有走到结尾的一律算没做完。 */
async function streamVerify(
	request: VerifyRequest,
	signal: AbortSignal,
	onProgress: (progress: VerifyProgress) => void,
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
	mode: PassMode;
	running: boolean;
	progress: VerifyProgress | null;
	failed: boolean;
};

const NOBODY: ReadonlySet<string> = new Set();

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
}: {
	turnId: string;
	outcome: SearchOutcome;
	assessAvailable: boolean;
	filters: SearchFilters;
	viewing: RosterView;
	/** 重取名单；完成后 outcome 已是新的。 */
	refresh: () => Promise<unknown>;
}) {
	const available =
		assessAvailable && outcome.order === "evidence" && outcome.verifiable;
	const due =
		available && outcome.order === "evidence" && outcome.frontierUnread > 0;
	const scope = JSON.stringify([turnId, filters]);
	const [last, setPass] = useState<Pass | null>(null);
	const [rechecking, setRechecking] = useState(NOBODY);
	const requests = useRef(new Set<AbortController>());
	const activePass = useRef<AbortController | null>(null);
	const pass = last?.scope === scope ? last : null;
	// 首屏还没来得及发起时也算在核验，不闪现「没看完」。
	const busy = pass ? pass.running : due;

	const abort = useCallback(() => {
		activePass.current = null;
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

	const run = (mode: PassMode) =>
		tracked(async (signal) => {
			const show = (change: Partial<Pass>) => {
				if (signal.aborted) return;
				setPass({
					scope,
					mode,
					running: true,
					progress: null,
					failed: false,
					...change,
				});
			};
			const list = paced(refresh);
			let progress: VerifyProgress | null = null;
			let failed = true;
			show({});
			try {
				const counts = await streamVerify(
					{ turnId, filters, mode },
					signal,
					(next) => {
						if (progress && next.done > progress.done) list.request();
						progress = next;
						show({ progress });
					},
				);
				failed = counts.failed > 0;
				list.stop();
				await refresh();
			} catch {
				// 断流时已存下的结论仍然有效，由用户重试接着看。
			} finally {
				list.stop();
				show({ running: false, progress, failed });
			}
		}, true);

	const reverifyPerson = (personId: string) =>
		tracked(async (signal) => {
			if (rechecking.has(personId)) return;
			setRechecking((ids) => new Set(ids).add(personId));
			let excluded = false;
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
						excluded = progress.excluded > 0;
					},
				);
				await refresh();
				if (signal.aborted) return;
				if (counts.failed > 0) toast.error(RECHECK_FAILED);
				else if (excluded && viewing === "roster")
					toast.success("重新核验后不符，已移出名单。");
				else if (!excluded && viewing === "excluded")
					toast.success("重新核验后确认留下，已回到名单。");
			} catch {
				if (!signal.aborted) toast.error(RECHECK_FAILED);
			} finally {
				if (!signal.aborted)
					setRechecking((ids) => {
						const rest = new Set(ids);
						rest.delete(personId);
						return rest;
					});
			}
		});

	// biome-ignore lint/correctness/useExhaustiveDependencies: scope 一变就中止为旧名单发起的请求
	useEffect(() => abort, [abort, scope]);
	const start = useEffectEvent(() => void run("frontier"));
	// biome-ignore lint/correctness/useExhaustiveDependencies: 换了搜索或筛选要重新发起；同一名单没看完时不自动重来
	useEffect(() => {
		if (due) start();
	}, [due, scope]);

	return {
		available,
		busy,
		progress: busy ? (pass?.progress ?? null) : null,
		/** 停下来了却还有人没看成：断流、读失败或被中止。 */
		failed: available && !busy && (due || pass?.failed === true),
		retry: () => void run(pass?.mode ?? "frontier"),
		verifyMore: () => void run("more"),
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
