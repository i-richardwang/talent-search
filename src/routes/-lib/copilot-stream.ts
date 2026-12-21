import type {
	CopilotStreamEvent,
	CopilotTurnInput,
} from "#/kernel/workspace-ops";
import { readEvents } from "./read-events";

export const COPILOT_FAILED = "AI 助手暂时没有回应，请稍后再试";

const streamUrl = (id: string) =>
	`/api/copilot?sessionId=${encodeURIComponent(id)}`;
export async function stopCopilot(id: string) {
	const response = await fetch(streamUrl(id), { method: "DELETE" });
	if (!response.ok) throw new Error("没能停止回复，请重试");
}
export async function streamCopilot(
	input: CopilotTurnInput | string,
	signal: AbortSignal,
	onEvent: (event: CopilotStreamEvent) => void,
	onConnected?: () => void,
): Promise<void> {
	const response =
		typeof input === "string"
			? await fetch(streamUrl(input), { signal })
			: await fetch("/api/copilot", {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify(input),
					signal,
				});
	if (!response.ok || !response.body) {
		const reason = await response.text().catch(() => "");
		throw new Error(reason || COPILOT_FAILED);
	}
	onConnected?.();
	return readEvents(response.body, onEvent);
}
