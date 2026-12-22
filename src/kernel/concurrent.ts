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

/** 等 work 完成；signal 先中止就不再等。 */
async function unlessAborted(work: Promise<void>, signal?: AbortSignal) {
	if (!signal) return work;
	const left = Promise.withResolvers<never>();
	const abort = () => left.reject(signal.reason);
	signal.addEventListener("abort", abort, { once: true });
	try {
		signal.throwIfAborted();
		await Promise.race([work, left.promise]);
	} finally {
		signal.removeEventListener("abort", abort);
	}
}

export type Seats = {
	/** 等前面占了这个键的都离开再做；做完、做坏或不等了都让出位置。 */
	run<T>(key: string, work: () => Promise<T>, signal?: AbortSignal): Promise<T>;
	/** 让出还没用上的全部位置。 */
	leave(): void;
};

/**
 * 按键排队：调用的当场就占好全部键的位置，之后再晚开工，先后也不变。
 * 几个键是一起占的，两次占位在每个键上的先后都相同，不会互相等死。
 */
export function lanes(): (keys: readonly string[]) => Seats {
	const tails = new Map<string, Promise<void>>();
	return (keys) => {
		const seats = new Map(
			[...new Set(keys)].map((key) => {
				const ahead = tails.get(key) ?? Promise.resolve();
				const { promise, resolve: leave } = Promise.withResolvers<void>();
				const tail = ahead.then(() => promise);
				tails.set(key, tail);
				void tail.then(() => {
					if (tails.get(key) === tail) tails.delete(key);
				});
				return [key, { ahead, leave }] as const;
			}),
		);
		return {
			async run(key, work, signal) {
				const seat = seats.get(key);
				if (!seat) throw new Error("没有占过这个位置");
				try {
					await unlessAborted(seat.ahead, signal);
					signal?.throwIfAborted();
					return await work();
				} finally {
					seat.leave();
				}
			},
			leave() {
				for (const { leave } of seats.values()) leave();
			},
		};
	};
}

/**
 * 同键的在途工作只执行一次，一份工作可以一次产出多个键的结果。
 * 订阅者各自可以提前退出；一份工作的订阅者全部退出时才中止它，并立刻让出键位，
 * 后来者不会接到一份已被中止的工作。结束即清理，失败不留存。
 */
export function singleflight<T>() {
	type Seat = { work: object; join: (signal?: AbortSignal) => Promise<T> };
	const flights = new Map<string, Seat>();
	return {
		/** 这个键在哪一份在途工作里；几个键的返回值相同就是同一份，会一起出结果。 */
		workOf: (key: string): object | undefined => flights.get(key)?.work,
		join(key: string, signal?: AbortSignal): Promise<T> {
			const seat = flights.get(key);
			return seat
				? seat.join(signal)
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
				const seat = { work: stop, join };
				flights.set(key, seat);
				return { key, seat };
			});
			const release = () => {
				for (const { key, seat } of seats)
					if (flights.get(key) === seat) flights.delete(key);
			};
			const results = work(stop.signal).finally(release);
			results.catch(() => {});
		},
	};
}
