import { createFileRoute, useLoaderData } from "@tanstack/react-router";
import { localDate } from "#/lib/format";
import { loadHomeLists } from "#/server/list-functions";
import { loadPoolTodos } from "#/server/talent-functions";
import { HomeScreen } from "./-components/home-screen";
import { useCommit } from "./-lib/commit";
import { useLocalDay } from "./-lib/local-day";

export const Route = createFileRoute("/")({
	validateSearch: (
		search: Record<string, unknown>,
	): { pool?: string; mode?: "keyword" } => {
		const pool = typeof search.pool === "string" ? search.pool.trim() : "";
		return {
			...(pool && pool.length <= 100 ? { pool } : {}),
			...(search.mode === "keyword" ? { mode: "keyword" as const } : {}),
		};
	},
	loader: async ({ context }) => {
		if (!context.user) return null;
		const today = localDate(new Date());
		const [lists, todos] = await Promise.all([
			loadHomeLists(),
			context.user.abilities["pool:operate"]
				? loadPoolTodos({ data: { today } })
				: null,
		]);
		return { today, todos, lists };
	},
	component: Home,
});

function Home() {
	// 路由层承接提交回调，保持 HomeScreen 不依赖 router，以便 tests/product-copy.test.tsx 直接渲染。
	const { commit, error } = useCommit();
	const { understanding, user } = useLoaderData({ from: "__root__" });
	const { mode, pool } = Route.useSearch();
	const scopedPool = user?.abilities["pool:read"] ? pool : undefined;
	const data = Route.useLoaderData();
	useLocalDay(data?.today, Route.id);
	const navigate = Route.useNavigate();
	return (
		<HomeScreen
			lists={data?.lists}
			todos={data?.todos}
			pool={scopedPool}
			clearPool={() => void navigate({ search: { mode }, replace: true })}
			asked={mode}
			error={error}
			onQuery={(input) => commit(input, { pool: scopedPool })}
			understanding={understanding}
		/>
	);
}
