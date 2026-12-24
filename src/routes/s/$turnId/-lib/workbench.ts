import { createContext, useLayoutEffect, useRef, useState } from "react";
import type { SearchOutcome } from "#/kernel/search/result";

export const SearchResultContext = createContext<SearchOutcome | null>(null);

/** 每次导航提供一份新快照。核验期间读失败，保留这一页最后一次成功的结果。 */
export function useWorkbench<T>(
	initial: T,
	read: (signal: AbortSignal) => Promise<T>,
) {
	const [snapshot, setSnapshot] = useState({
		initial,
		data: initial,
		stale: false,
	});
	if (snapshot.initial !== initial)
		setSnapshot({ initial, data: initial, stale: false });

	const source = useRef({ initial, read });
	useLayoutEffect(() => {
		source.current = { initial, read };
	});

	async function refresh(signal: AbortSignal) {
		while (!signal.aborted) {
			const base = source.current;
			const result = await base.read(signal).then(
				(data) => ({ data, stale: false }) as const,
				() => ({ stale: true }) as const,
			);
			if (signal.aborted) return;
			// 核验期间可以展开下一页，旧页的响应不能截短新名单。
			if (base.initial !== source.current.initial) continue;
			setSnapshot((previous) => ({ ...previous, ...result }));
			return;
		}
	}

	return { data: snapshot.data, stale: snapshot.stale, refresh };
}
