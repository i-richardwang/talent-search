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

/** 给 signal 再加一个时限：有人要求停下或时间到了，哪个先来都中止。 */
export function limited(signal: AbortSignal, ms: number): AbortSignal {
	return AbortSignal.any([signal, AbortSignal.timeout(Math.max(0, ms))]);
}

/** 占到名额才执行 work；signal 中止时退出排队。 */
export type Gate = <T>(
	work: () => Promise<T>,
	signal?: AbortSignal,
) => Promise<T>;

/** 上限可传函数：每次放行时现取，改了配置对后续排队立即生效。 */
export function gate(limit: number | (() => number)): Gate {
	const cap = typeof limit === "number" ? () => limit : limit;
	let running = 0;
	const waiting: (() => void)[] = [];
	const admit = () => {
		while (running < cap()) {
			const next = waiting.shift();
			if (!next) return;
			running++;
			next();
		}
	};
	return async <T>(
		work: () => Promise<T>,
		signal?: AbortSignal,
	): Promise<T> => {
		signal?.throwIfAborted();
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
			admit();
		});
		try {
			signal?.throwIfAborted();
			return await work();
		} finally {
			running--;
			admit();
		}
	};
}

/** 同键的工作按先来后到一件一件做，不同键互不等待；没人排队的键随即清掉。 */
export function keyedQueue() {
	const lanes = new Map<string, { gate: Gate; waiting: number }>();
	return async <T>(
		key: string,
		work: () => Promise<T>,
		signal?: AbortSignal,
	): Promise<T> => {
		const lane = lanes.get(key) ?? { gate: gate(1), waiting: 0 };
		lanes.set(key, lane);
		lane.waiting++;
		try {
			return await lane.gate(work, signal);
		} finally {
			if (--lane.waiting === 0) lanes.delete(key);
		}
	};
}

/**
 * 同键的在途工作只执行一次，一份工作可以一次产出多个键的结果。
 * 订阅者各自可以提前退出；一份工作的订阅者全部退出时才中止它，并立刻让出键位，
 * 后来者不会接到一份已被中止的工作。结束即清理，失败不留存。
 */
export function singleflight<T>() {
	const flights = new Map<string, (signal?: AbortSignal) => Promise<T>>();
	return {
		has: (key: string) => flights.has(key),
		join(key: string, signal?: AbortSignal): Promise<T> {
			const join = flights.get(key);
			return join
				? join(signal)
				: Promise.reject(new Error("没有这份在途工作"));
		},
		launch(
			keys: readonly string[],
			work: (signal: AbortSignal) => Promise<readonly T[]>,
		) {
			const stop = new AbortController();
			let subscribers = 0;
			const seats = keys.map((key, i) => {
				const join = (signal?: AbortSignal) => {
					const mine = results.then((all) => all[i] as T);
					if (!signal) {
						subscribers++;
						return mine;
					}
					if (signal.aborted) return Promise.reject(signal.reason);
					subscribers++;
					return new Promise<T>((resolve, reject) => {
						const leave = () => {
							reject(signal.reason);
							if (--subscribers > 0) return;
							release();
							stop.abort(signal.reason);
						};
						signal.addEventListener("abort", leave, { once: true });
						mine
							.then(resolve, reject)
							.finally(() => signal.removeEventListener("abort", leave));
					});
				};
				flights.set(key, join);
				return { key, join };
			});
			const release = () => {
				for (const { key, join } of seats)
					if (flights.get(key) === join) flights.delete(key);
			};
			const results = work(stop.signal).finally(release);
			results.catch(() => {});
		},
	};
}
