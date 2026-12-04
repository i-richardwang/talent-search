import { useRouter } from "@tanstack/react-router";
import { useCallback, useEffect, useState } from "react";
import { poll } from "#/routes/-lib/poll";
import { useRecents } from "#/routes/-lib/recents";
import { retryTurn, turnAttempt } from "#/server/functions";
import type { Attempt, AttemptFault, Progress, Turn } from "#/server/turn";

export const FAULT_COPY: Record<
	AttemptFault,
	{
		title: string;
		hint: string;
		retry: boolean;
		keyword: boolean;
	}
> = {
	unconfigured: {
		title: "AI 搜索还没开通",
		hint: "可以先用关键词搜索。",
		retry: false,
		keyword: true,
	},
	unreachable: {
		title: "AI 服务暂时连不上",
		hint: "这句需求已经记下，稍后点重试就行；着急的话可以先用关键词搜索。",
		retry: true,
		keyword: true,
	},
	rejected: {
		title: "AI 服务出了问题",
		hint: "这句需求已经记下，稍后点重试就行；一直不行请联系管理员。",
		retry: true,
		keyword: true,
	},
	unanswered: {
		title: "没能理解这段需求",
		hint: "重试一次，或者换个说法再说一遍。",
		retry: true,
		keyword: false,
	},
	broken: {
		title: "这次没有完成",
		hint: "多半是网络或服务器的临时问题，重试一下；一直不行请联系管理员。",
		retry: true,
		keyword: false,
	},
};

export const FAULT_EXIT_LABEL = {
	retry: "重试",
	keyword: "改用关键词搜索",
} as const;

type FaultExit = keyof typeof FAULT_EXIT_LABEL;

export function faultExits(fault: AttemptFault): FaultExit[] {
	const copy = FAULT_COPY[fault];
	return (["retry", "keyword"] as const).filter((exit) => copy[exit]);
}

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
