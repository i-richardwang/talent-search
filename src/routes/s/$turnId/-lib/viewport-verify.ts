import { createContext, useEffect, useMemo, useSyncExternalStore } from "react";
import type { RankedResult, SearchOutcome } from "#/capabilities/search/result";
import {
	needsVerification,
	type PersonVerification,
	VERIFY_PEOPLE_MAX,
	type VerifyStreamEvent,
} from "#/kernel/search/verification";
import { readEvents } from "../../../-lib/read-events";

export const AUTO_VERIFY_LIMIT = 15;
export const SearchResultContext = createContext<RankedResult | undefined>(
	undefined,
);
export type VerificationFilter = "all" | "fit" | "hideUnfit";

export function mergeVerification(
	result: RankedResult,
	live?: PersonVerification,
): RankedResult {
	if (!live || live.personId !== result.person.personId) return result;
	const evidence = result.evidence.map((e) => {
		const claim = live.claims.find(
			(c) =>
				c.conditionId === e.conditionId && c.experienceId === e.experienceId,
		);
		if (!claim || claim.status === "pending") return e;
		return {
			...e,
			verdict: claim.status,
			matchScore: claim.score,
			quote: claim.quote,
			reason: claim.reason,
		};
	});
	return { ...result, verification: live, evidence };
}

type Snapshot = {
	live: ReadonlyMap<string, PersonVerification>;
	busy: ReadonlySet<string>;
	filter: VerificationFilter;
};

function overlayFor(result: RankedResult, live: Snapshot["live"]) {
	return needsVerification(result.verification)
		? live.get(result.person.personId)
		: undefined;
}

function viewport(turnId: string) {
	let current: Snapshot = { live: new Map(), busy: new Set(), filter: "all" };
	const listeners = new Set<() => void>();
	const requests = new Set<AbortController>();
	function update(change: Partial<Snapshot>) {
		current = { ...current, ...change };
		for (const notify of listeners) notify();
	}

	async function start(people: PersonVerification[]) {
		const pending = new Map(
			people
				.filter((v) => !current.busy.has(v.personId))
				.map((v) => [v.personId, v]),
		);
		if (!pending.size) return;
		const controller = new AbortController();
		requests.add(controller);
		const { signal } = controller;
		const personIds = [...pending.keys()];
		update({ busy: new Set([...current.busy, ...personIds]) });
		function receive(event: VerifyStreamEvent) {
			if (signal.aborted || event.type !== "person") return;
			const v = event.result;
			if (!Array.isArray(v.claims) || !pending.delete(v.personId)) return;
			const busy = new Set(current.busy);
			busy.delete(v.personId);
			update({ busy, live: new Map(current.live).set(v.personId, v) });
		}
		try {
			const response = await fetch("/api/search/verify", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ turnId, personIds }),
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
					live.set(id, { ...v, failed: true });
					busy.delete(id);
				}
				update({ busy, live });
			}
		}
	}

	return {
		get: () => current,
		subscribe(notify: () => void) {
			listeners.add(notify);
			return () => {
				listeners.delete(notify);
			};
		},
		start,
		setFilter: (filter: VerificationFilter) => update({ filter }),
		cancel() {
			for (const controller of requests) controller.abort();
			requests.clear();
			if (current.busy.size) update({ busy: new Set() });
		},
	};
}

export function useViewportVerify(
	turnId: string,
	outcome: SearchOutcome,
	assessAvailable: boolean,
) {
	const client = useMemo(() => viewport(turnId), [turnId]);
	const { live, busy, filter } = useSyncExternalStore(
		client.subscribe,
		client.get,
		client.get,
	);
	const enabled =
		outcome.order === "evidence" && outcome.verifiable && assessAvailable;
	const merged = useMemo(
		() =>
			outcome.order === "evidence" && outcome.verifiable
				? outcome.results.map((r) => mergeVerification(r, overlayFor(r, live)))
				: null,
		[outcome, live],
	);
	useEffect(() => (enabled ? client.cancel : undefined), [client, enabled]);
	useEffect(() => {
		if (!enabled || outcome.order !== "evidence") return;
		const first = outcome.results
			.slice(0, AUTO_VERIFY_LIMIT)
			.map((r) => overlayFor(r, client.get().live) ?? r.verification)
			.filter((v) => !v.failed && needsVerification(v));
		void client.start(first);
	}, [enabled, client, outcome.order, outcome.results]);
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
	const pending =
		enabled && merged
			? merged
					.map((r) => r.verification)
					.filter((v) => needsVerification(v) && !busy.has(v.personId))
			: [];
	const next = pending.filter((v) => !v.failed).slice(0, VERIFY_PEOPLE_MAX);
	const retry = pending.filter((v) => v.failed).slice(0, VERIFY_PEOPLE_MAX);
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
					verifyMore: () => client.start(next),
					retryFailed: () => client.start(retry),
					retryPerson: (id: string) =>
						client.start(pending.filter((v) => v.personId === id && v.failed)),
				}
			: undefined,
	};
}
export type VerificationControls = NonNullable<
	ReturnType<typeof useViewportVerify>["controls"]
>;
