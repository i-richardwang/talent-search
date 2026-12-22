import { useRouter } from "@tanstack/react-router";
import { useEffect, useEffectEvent, useState } from "react";
import type { AttemptFault } from "#/kernel/search/attempt-fault";
import type { TraceStep } from "#/kernel/search/trace";
import type { CompileStreamEvent, Progress, Turn } from "#/kernel/search/turn";
import { retryTurn } from "#/surfaces/rpc/search-functions";
import { useHistory } from "../../../-lib/history";
import { refreshSection } from "../../../-lib/refresh";
import { followRunStream } from "../../../-lib/run-stream";

type Live = Progress & { fault: AttemptFault | null };

const compileUrl = (turnId: string, afterSeq = 0) =>
	`/api/search/compile?turnId=${encodeURIComponent(turnId)}&afterSeq=${afterSeq}`;

/** 这一轮还没理解完时订阅它的进度：每一步即时到达，理解完刷新页面数据，没完成给出原因。 */
export function useAttempt(latest: Turn): {
	working: boolean;
	fault: AttemptFault | null;
	retry: () => void;
	progress: Progress | null;
} {
	const router = useRouter();
	const history = useHistory();
	const turnId = latest.id;
	const { settled } = latest;
	const [read, setRead] = useState<{ turnId: string; state: Live } | null>(
		null,
	);
	// 重试换了一次运行：计数变了订阅随之重建。
	const [round, setRound] = useState(0);
	const state: Live =
		read?.turnId === turnId
			? read.state
			: {
					trace: latest.trace ?? [],
					startedAt: latest.startedAt,
					fault: latest.fault,
				};
	const fault = settled ? null : state.fault;
	const working = !settled && fault === null;
	const { startedAt } = state;
	const ended = useEffectEvent((next: AttemptFault | null) => {
		void history.reload();
		if (next === null) void refreshSection(router, "/s/$turnId");
	});

	// biome-ignore lint/correctness/useExhaustiveDependencies: round 只用来在重试后重建订阅
	useEffect(() => {
		if (!working) return;
		const controller = new AbortController();
		const { signal } = controller;
		let trace: TraceStep[] = [];
		const show = (next: AttemptFault | null) =>
			setRead({ turnId, state: { trace, startedAt, fault: next } });
		followRunStream<CompileStreamEvent>({
			url: (afterSeq) => compileUrl(turnId, afterSeq),
			signal,
			isTerminal: (event) => event.type !== "step",
			failed: "broken",
			onEvent: (event) => {
				if (event.type === "step") {
					trace = [...trace, event.step];
					show(null);
				} else if (event.type === "settled") {
					ended(null);
				} else {
					show(event.fault);
					ended(event.fault);
				}
			},
		}).catch(() => {
			if (!signal.aborted) show("broken");
		});
		return () => controller.abort();
	}, [working, turnId, round]);

	const retry = () =>
		retryTurn({ data: { turnId } })
			.then(() => {
				setRead({
					turnId,
					state: { trace: [], startedAt: Date.now(), fault: null },
				});
				setRound((n) => n + 1);
				void history.reload();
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
