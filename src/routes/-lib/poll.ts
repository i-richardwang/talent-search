/** 没有 document 的环境（测试、服务端）当作一直看得见。 */
const visible = () =>
	typeof document === "undefined" || document.visibilityState === "visible";

/**
 * 隔 interval 读一次，直到 read 说不用再读；上一次读完才排下一次。
 * 标签页切到后台时停下，切回来马上读一次再接着排。
 */
export function poll(
	interval: number,
	read: (signal: AbortSignal) => Promise<boolean>,
): () => void {
	const controller = new AbortController();
	const { signal } = controller;
	let timer: ReturnType<typeof setTimeout> | null = null;
	let idle = true;

	function pause() {
		if (timer) clearTimeout(timer);
		timer = null;
	}
	function schedule(delay: number) {
		if (idle && !signal.aborted && visible()) timer = setTimeout(tick, delay);
	}
	async function tick() {
		timer = null;
		idle = false;
		let again = true;
		try {
			again = await read(signal);
		} catch {
			// 单次读取失败不代表服务端任务失败，下一轮继续
		}
		idle = again;
		if (again) schedule(interval);
		else stop();
	}
	function onVisibility() {
		pause();
		schedule(0);
	}
	function stop() {
		controller.abort();
		pause();
		if (typeof document !== "undefined")
			document.removeEventListener("visibilitychange", onVisibility);
	}

	if (typeof document !== "undefined")
		document.addEventListener("visibilitychange", onVisibility);
	schedule(interval);
	return stop;
}
