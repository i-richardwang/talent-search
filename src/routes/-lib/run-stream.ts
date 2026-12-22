import { readEvents } from "./read-events";

const RECONNECTS = 5;
const RECONNECT_BASE_MS = 500;

export type RunStream<T> = {
	/** 订阅地址；断线后带上已收到的最大 seq 续读，不重放也不漏。 */
	url: (afterSeq: number) => string;
	/** 第一次请求不是订阅本身时（发消息的 POST 直接回事件流）由它发起。 */
	open?: (signal: AbortSignal) => Promise<Response>;
	afterSeq?: number;
	signal: AbortSignal;
	onEvent: (event: T) => void;
	/** 收到它之后运行就结束了，流正常关闭。 */
	isTerminal: (event: T) => boolean;
	onConnected?: () => void;
	failed: string;
};

function pause(ms: number, signal: AbortSignal) {
	return new Promise<void>((resolve) => {
		const done = () => {
			clearTimeout(timer);
			signal.removeEventListener("abort", done);
			resolve();
		};
		const timer = setTimeout(done, ms);
		signal.addEventListener("abort", done, { once: true });
	});
}

/**
 * 订阅一次运行的事件直到它结束。搜索理解与 AI 助手回复共用：
 * 流没等到结束事件就断了（网络抖动、代理超时）时自动重连续读，连着几次都连不上才报错。
 */
export async function followRunStream<T>({
	url,
	open,
	afterSeq = 0,
	signal,
	onEvent,
	isTerminal,
	onConnected,
	failed,
}: RunStream<T>): Promise<void> {
	let last = afterSeq;
	let ended = false;
	let connect = open ?? ((s: AbortSignal) => fetch(url(last), { signal: s }));
	for (let dropped = 0; ; ) {
		let progressed = false;
		try {
			const response = await connect(signal);
			if (!response.ok || !response.body) {
				const reason = await response.text().catch(() => "");
				// 服务端明确拒绝（不存在、无权、冲突）不是断线，重连没有意义。
				throw Object.assign(new Error(reason || failed), { final: true });
			}
			onConnected?.();
			await readEvents<T>(response.body, (event, seq) => {
				if (seq !== null) {
					if (seq <= last) return;
					last = seq;
				}
				progressed = true;
				if (isTerminal(event)) ended = true;
				onEvent(event);
			});
		} catch (error) {
			if (signal.aborted) return;
			if ((error as { final?: boolean }).final) throw error;
		}
		if (ended || signal.aborted) return;
		dropped = progressed ? 1 : dropped + 1;
		if (dropped > RECONNECTS) throw new Error(failed);
		await pause(RECONNECT_BASE_MS * 2 ** (dropped - 1), signal);
		if (signal.aborted) return;
		connect = (s) => fetch(url(last), { signal: s });
	}
}
