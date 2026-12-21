import { createContext, useEffect, useMemo, useSyncExternalStore } from "react";
import type { SearchFilters } from "#/capabilities/search/params";
import type { RankedResult, SearchOutcome } from "#/capabilities/search/result";
import {
	needsVerification,
	type PersonVerification,
	type SegmentConclusion,
	VERIFY_PEOPLE_MAX,
	type VerifyStreamEvent,
} from "#/kernel/search/verification";
import { readEvents } from "../../../-lib/read-events";

/** 浏览器不支持视口观察时退回的自动核验范围。 */
export const AUTO_VERIFY_LIMIT = 15;
const NEAR_VIEWPORT = "200px 0px";
const SETTLE_MS = 120;

export const SearchResultContext = createContext<RankedResult | undefined>(
	undefined,
);
export type VerificationFilter = "all" | "fit" | "hideUnfit";

/** 流里到达的结论与服务端重读的名单同形：人员结论加逐段结论。 */
export type LiveVerification = {
	verification: PersonVerification;
	segments: readonly SegmentConclusion[];
	/** 用户要求重新核验得到的结论：名单上已有完整结论时也以它为准。 */
	forced?: boolean;
};

const segmentKey = (conditionId: string, experienceId: number) =>
	`${conditionId}\u0001${experienceId}`;

export function mergeVerification(
	result: RankedResult,
	live?: LiveVerification,
): RankedResult {
	if (!live || live.verification.personId !== result.person.personId)
		return result;
	const concluded = new Map(
		live.segments.map((s) => [
			segmentKey(s.conditionId, s.experienceId),
			s.result,
		]),
	);
	const evidence = result.evidence.map((e) => {
		const found = concluded.get(segmentKey(e.conditionId, e.experienceId));
		return found
			? {
					...e,
					verdict: found.verdict,
					matchScore: found.score,
					quote: found.quote,
					reason: found.reason,
				}
			: e;
	});
	return { ...result, verification: live.verification, evidence };
}

type Snapshot = {
	/** live 所属的筛选口径；换了筛选，旧结论不再叠加到新名单上。 */
	scope: string;
	live: ReadonlyMap<string, LiveVerification>;
	busy: ReadonlySet<string>;
	filter: VerificationFilter;
};

const NOTHING_LIVE: Snapshot["live"] = new Map();
const NOBODY: ReadonlyMap<string, PersonVerification> = new Map();
const scopeOf = (filters: SearchFilters) => JSON.stringify(filters);

function waits(v: PersonVerification, busy: ReadonlySet<string>) {
	return needsVerification(v) && !busy.has(v.personId);
}

/** 名单上还没核验完的人叠加流里到达的结论；已有完整结论的人只叠加重新核验的结果。 */
function liveFor(
	result: RankedResult,
	overlay: ReadonlyMap<string, LiveVerification>,
) {
	const live = overlay.get(result.person.personId);
	return live && (live.forced || needsVerification(result.verification))
		? live
		: undefined;
}

function viewport(turnId: string) {
	let current: Snapshot = {
		scope: scopeOf({}),
		live: NOTHING_LIVE,
		busy: new Set(),
		filter: "all",
	};
	let filters: SearchFilters = {};
	let rows = NOBODY;
	const listeners = new Set<() => void>();
	const requests = new Set<AbortController>();
	const near = new Set<string>();
	let settling: ReturnType<typeof setTimeout> | undefined;

	function update(change: Partial<Snapshot>) {
		current = { ...current, ...change };
		for (const notify of listeners) notify();
	}

	/** force：已有结论的人也整个重新核验，新结论覆盖旧结论。 */
	async function start(ids: readonly string[], force = false) {
		const pending = new Map<string, PersonVerification>();
		for (const id of ids) {
			const v = rows.get(id);
			if (v && !current.busy.has(id) && (force || needsVerification(v)))
				pending.set(id, v);
		}
		if (!pending.size) return;
		const controller = new AbortController();
		requests.add(controller);
		const { signal } = controller;
		const personIds = [...pending.keys()];
		update({ busy: new Set([...current.busy, ...personIds]) });
		function receive(event: VerifyStreamEvent) {
			if (signal.aborted || event.type !== "person") return;
			const { result, segments } = event;
			if (!Array.isArray(result.claims) || !pending.delete(result.personId))
				return;
			const busy = new Set(current.busy);
			busy.delete(result.personId);
			update({
				busy,
				live: new Map(current.live).set(result.personId, {
					verification: result,
					segments: Array.isArray(segments) ? segments : [],
					...(force && { forced: true }),
				}),
			});
		}
		try {
			const response = await fetch("/api/search/verify", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					turnId,
					personIds,
					filters,
					...(force && { force }),
				}),
				signal,
			});
			if (response.status === 200 && response.body)
				await readEvents(response.body, receive);
		} catch {
			// 断流只标记尚未收到回执的人，已经展示的核验结果仍然有效。
		} finally {
			requests.delete(controller);
			if (!signal.aborted && pending.size) {
				const live = new Map(current.live);
				const busy = new Set(current.busy);
				for (const [id, v] of pending) {
					live.set(id, {
						verification: { ...v, failed: true },
						segments: live.get(id)?.segments ?? [],
						...(force && { forced: true }),
					});
					busy.delete(id);
				}
				update({ busy, live });
			}
		}
	}

	function verifyNear() {
		settling = undefined;
		const ids = [...near].filter((id) => {
			const v = rows.get(id);
			return v !== undefined && !v.failed && waits(v, current.busy);
		});
		for (let i = 0; i < ids.length; i += VERIFY_PEOPLE_MAX)
			void start(ids.slice(i, i + VERIFY_PEOPLE_MAX));
	}

	const observer =
		typeof IntersectionObserver === "undefined"
			? null
			: new IntersectionObserver(
					(entries) => {
						for (const { target, isIntersecting } of entries) {
							const id = (target as HTMLElement).dataset.personId;
							if (!id) continue;
							if (isIntersecting) near.add(id);
							else near.delete(id);
						}
						schedule();
					},
					// scrollMargin 让缓冲区在名单自己的滚动容器里同样生效。
					{ rootMargin: NEAR_VIEWPORT, scrollMargin: NEAR_VIEWPORT },
				);

	/** 滚动期间合批：停下来才发请求，不为一掠而过的行调用核验。 */
	function schedule() {
		clearTimeout(settling);
		if (observer) settling = setTimeout(verifyNear, SETTLE_MS);
		else verifyNear();
	}

	function abort() {
		clearTimeout(settling);
		for (const controller of requests) controller.abort();
		requests.clear();
		if (current.busy.size) update({ busy: new Set() });
	}

	return {
		get: () => current,
		subscribe(notify: () => void) {
			listeners.add(notify);
			return () => {
				listeners.delete(notify);
			};
		},
		/** 对齐当前名单；筛选一变，旧口径下的在途请求与结论随即作废。 */
		show(next: SearchFilters, listed: ReadonlyMap<string, PersonVerification>) {
			const scope = scopeOf(next);
			if (scope !== current.scope) {
				abort();
				update({ scope, live: NOTHING_LIVE });
			}
			filters = next;
			rows = listed;
			if (!observer) {
				near.clear();
				for (const id of [...rows.keys()].slice(0, AUTO_VERIFY_LIMIT))
					near.add(id);
			}
			schedule();
		},
		observe(row: HTMLElement | null) {
			if (!row || !observer) return;
			observer.observe(row);
			return () => {
				observer.unobserve(row);
				const id = row.dataset.personId;
				if (id) near.delete(id);
			};
		},
		/** 打开详情的人不等滚动与合批，立刻单独核验。 */
		focus(id: string) {
			if (!rows.get(id)?.failed) void start([id]);
		},
		start,
		/** 失败后重试：原本就有完整结论的人是重新核验失败，重试仍是重新核验。 */
		retry(id: string) {
			const v = rows.get(id);
			if (v?.failed) void start([id], !needsVerification(v));
		},
		reverify: (id: string) => start([id], true),
		setFilter: (filter: VerificationFilter) => update({ filter }),
		abort,
	};
}

export function useViewportVerify(
	turnId: string,
	outcome: SearchOutcome,
	assessAvailable: boolean,
	filters: SearchFilters = {},
	personId?: string,
) {
	const client = useMemo(() => viewport(turnId), [turnId]);
	const { scope, live, busy, filter } = useSyncExternalStore(
		client.subscribe,
		client.get,
		client.get,
	);
	const enabled =
		outcome.order === "evidence" && outcome.verifiable && assessAvailable;
	const shown = scopeOf(filters);
	const overlay = scope === shown ? live : NOTHING_LIVE;
	const merged = useMemo(
		() =>
			outcome.order === "evidence" && outcome.verifiable
				? outcome.results.map((r) => mergeVerification(r, liveFor(r, overlay)))
				: null,
		[outcome, overlay],
	);
	useEffect(() => (enabled ? client.abort : undefined), [client, enabled]);
	// biome-ignore lint/correctness/useExhaustiveDependencies: filters 以其内容 shown 为准，内容不变不重置口径
	useEffect(() => {
		client.show(
			filters,
			enabled && merged
				? new Map(merged.map((r) => [r.person.personId, r.verification]))
				: NOBODY,
		);
	}, [enabled, client, shown, merged]);
	// 依赖 merged：名单换了口径或重读后，仍打开着的人重新插队。
	// biome-ignore lint/correctness/useExhaustiveDependencies: 见上
	useEffect(() => {
		if (enabled && personId) client.focus(personId);
	}, [enabled, client, personId, merged]);
	const visible = useMemo<SearchOutcome>(() => {
		if (!merged || outcome.order !== "evidence") return outcome;
		const results =
			filter === "all"
				? merged
				: merged.filter(({ verification: v }) =>
						filter === "fit" ? v.status === "fit" : v.status !== "unfit",
					);
		return { ...outcome, results };
	}, [merged, outcome, filter]);
	const waiting =
		enabled && merged
			? merged.map((r) => r.verification).filter((v) => waits(v, busy))
			: [];
	const idsOf = (failed: boolean) =>
		waiting.filter((v) => Boolean(v.failed) === failed).map((v) => v.personId);
	const next = idsOf(false);
	const retry = idsOf(true);
	return {
		visible,
		merged,
		controls: merged
			? {
					filter,
					setFilter: client.setFilter,
					busy,
					available: enabled,
					more: next.length,
					failures: retry.length,
					verifyMore: () => client.start(next.slice(0, VERIFY_PEOPLE_MAX)),
					retryFailed: () => client.start(retry.slice(0, VERIFY_PEOPLE_MAX)),
					retryPerson: client.retry,
					reverifyPerson: client.reverify,
					observe: client.observe,
					abort: client.abort,
				}
			: undefined,
	};
}
export type VerificationControls = NonNullable<
	ReturnType<typeof useViewportVerify>["controls"]
>;
