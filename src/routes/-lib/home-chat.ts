import { useLocation, useNavigate } from "@tanstack/react-router";
import { useWorkspaceContext } from "#/components/workspace-context";
import type { RecentSession } from "#/kernel/history";

/** 首页居中展开的对话，由 `/?chat=<对话编号 | new>` 决定；不在首页或没在对话时为 null。 */
export function useHomeChat(): string | null {
	return useLocation({
		select: ({ pathname, searchStr }) =>
			pathname === "/"
				? new URLSearchParams(searchStr).get("chat")?.trim() || null
				: null,
	});
}

/** 打开一段历史对话：搜过人的回到那份名单，助手在旁边接着聊；只聊过天的在首页居中展开。 */
export function useOpenSession() {
	const workspace = useWorkspaceContext();
	const navigate = useNavigate();
	return ({
		sessionId,
		latestTurnId,
	}: Pick<RecentSession, "sessionId" | "latestTurnId">) => {
		if (latestTurnId) {
			workspace?.openSession(sessionId);
			return navigate({
				to: "/s/$turnId",
				params: { turnId: latestTurnId },
				search: {},
			});
		}
		workspace?.selectSession(sessionId);
		return navigate({ to: "/", search: { chat: sessionId } });
	};
}
