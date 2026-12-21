export async function concurrently<T>(
	items: readonly T[],
	limit: number,
	work: (item: T, stopped: AbortSignal) => Promise<void>,
): Promise<void> {
	const stop = new AbortController();
	let next = 0;
	await Promise.all(
		Array.from({ length: Math.min(limit, items.length) }, async () => {
			try {
				while (!stop.signal.aborted && next < items.length) {
					const item = items[next++];
					if (item !== undefined) await work(item, stop.signal);
				}
			} catch (error) {
				if (!stop.signal.aborted) stop.abort(error);
			}
		}),
	);
	if (stop.signal.aborted) throw stop.signal.reason;
}

export function gate(limit: number) {
	let running = 0;
	const waiting: (() => void)[] = [];
	return async <T>(
		work: () => Promise<T>,
		signal?: AbortSignal,
	): Promise<T> => {
		signal?.throwIfAborted();
		if (running >= limit)
			await new Promise<void>((resolve, reject) => {
				const resume = () => {
					signal?.removeEventListener("abort", abort);
					resolve();
				};
				const abort = () => {
					waiting.splice(waiting.indexOf(resume), 1);
					reject(signal?.reason);
				};
				waiting.push(resume);
				signal?.addEventListener("abort", abort, { once: true });
			});
		else running++;
		try {
			signal?.throwIfAborted();
			return await work();
		} finally {
			// 直接将并发槽位转交给队首等待者，不减少 running 计数
			const next = waiting.shift();
			if (next) next();
			else running--;
		}
	};
}
