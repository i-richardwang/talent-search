import { useRouter } from "@tanstack/react-router";
import { useCallback, useEffect, useState } from "react";
import type { AttemptFault } from "#/capabilities/search/attempt-fault";
import type { Attempt, Progress, Turn } from "#/capabilities/search/turn-store";
import { poll } from "#/routes/-lib/poll";
import { useRecents } from "#/routes/-lib/recents";
import { retryTurn, turnAttempt } from "#/surfaces/rpc/search-functions";

const PROGRESS_POLL_MS = 1000;

export function useAttempt(latest: Turn): {
	working: boolean;
	fault: AttemptFault | null;
	retry: () => void;
	progress: Progress | null;
} {
	const router = useRouter();
	const { reload } = useRecents();
	const turnId = latest.id;
	const { settled } = latest;
	const [read, setRead] = useState<{
		turnId: string;
		state: Attempt;
	} | null>(null);
	const state: Attempt =
		read?.turnId === turnId
			? read.state
			: {
					trace: latest.trace ?? [],
					startedAt: latest.startedAt,
					fault: latest.fault,
					settled,
				};
	const fault = settled ? null : state.fault;
	const working = !settled && fault === null;

	const show = useCallback(
		(next: Attempt | null) => {
			if (!next) return;
			if (next.settled) void router.invalidate();
			else setRead({ turnId, state: next });
		},
		[router, turnId],
	);

	useEffect(() => {
		if (!working) return;
		return poll(PROGRESS_POLL_MS, async (signal) => {
			const next = await turnAttempt({ data: { turnId }, signal });
			if (signal.aborted) return false;
			show(next);
			return !next?.settled && !next?.fault;
		});
	}, [working, turnId, show]);

	const retry = () =>
		retryTurn({ data: { turnId } })
			.then((next) => {
				show(next);
				void reload();
			})
			.catch(() => {
				setRead({ turnId, state: { ...state, fault: "broken" } });
			});

	return {
		working,
		fault,
		retry,
		progress: settled
			? null
			: { trace: state.trace, startedAt: state.startedAt },
	};
}
