import {
	createFileRoute,
	useLoaderData,
	useNavigate,
} from "@tanstack/react-router";
import { useViewerPermissions } from "#/components/viewer-permissions";
import { useWorkspaceContext } from "#/components/workspace-context";
import { localDate } from "#/kernel/format";
import { loadHomeLists } from "#/surfaces/rpc/list-functions";
import { loadCandidateTodos } from "#/surfaces/rpc/talent-functions";
import { HomeScreen } from "./-components/home-screen";
import { useCommit } from "./-lib/commit";
import { useLocalDay } from "./-lib/local-day";

export const Route = createFileRoute("/")({
	validateSearch: (
		search: Record<string, unknown>,
	): { mode?: "keyword"; chat?: string } => ({
		...(search.mode === "keyword" ? { mode: "keyword" as const } : {}),
		...(typeof search.chat === "string" && search.chat.trim()
			? { chat: search.chat.trim() }
			: {}),
	}),
	loader: async ({ context }) => {
		if (!context.user) return null;
		const today = localDate(new Date());
		const [lists, todos] = await Promise.all([
			context.user.abilities["list:read"] ? loadHomeLists() : [],
			context.user.abilities["pool:operate"]
				? loadCandidateTodos({ data: { today } })
				: null,
		]);
		return { today, todos, lists };
	},
	component: Home,
});

function Home() {
	// 路由层承接提交回调，保持 HomeScreen 不依赖 router，以便 tests/product-copy.test.tsx 直接渲染。
	const { copilot } = useViewerPermissions();
	const workspace = useWorkspaceContext();
	const navigate = useNavigate();
	const { commit, error } = useCommit();
	const { understanding } = useLoaderData({ from: "__root__" });
	const { mode } = Route.useSearch();
	const data = Route.useLoaderData();
	useLocalDay(data?.today, Route.id);
	return (
		<HomeScreen
			lists={data?.lists}
			todos={data?.todos}
			asked={mode}
			error={error}
			onQuery={(input) => {
				if (copilot && workspace && input.kind === "sentence") {
					workspace.requestCopilot({
						kind: "ask",
						fresh: true,
						surface: "stage",
						text: input.text,
					});
					void navigate({ to: "/", search: { chat: "new" } });
					return true;
				}
				return commit(input);
			}}
			understanding={understanding}
		/>
	);
}
