import type {
	CopilotStreamEvent,
	CopilotTurnInput,
} from "#/kernel/workspace-ops";

export const COPILOT_FAILED = "AI 助手暂时没有回应，请稍后再试";

/** 发起一轮整理并逐条交出服务端推回的事件；中止 signal 即停止这一轮。 */
export async function streamCopilot(
	input: CopilotTurnInput,
	signal: AbortSignal,
	onEvent: (event: CopilotStreamEvent) => void,
): Promise<void> {
	const response = await fetch("/api/copilot", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(input),
		signal,
	});
	if (!response.ok || !response.body) {
		const reason = await response.text().catch(() => "");
		throw new Error(reason || COPILOT_FAILED);
	}
	const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
	let buffer = "";
	for (;;) {
		const { done, value } = await reader.read();
		if (done) return;
		buffer += value;
		for (let end = buffer.indexOf("\n\n"); end !== -1; ) {
			const data = buffer
				.slice(0, end)
				.split("\n")
				.filter((line) => line.startsWith("data: "))
				.map((line) => line.slice("data: ".length))
				.join("\n");
			buffer = buffer.slice(end + 2);
			if (data) onEvent(JSON.parse(data) as CopilotStreamEvent);
			end = buffer.indexOf("\n\n");
		}
	}
}
