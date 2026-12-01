import { createFileRoute, useLoaderData } from "@tanstack/react-router";
import { localDate } from "#/lib/format";
import { loadHomeLists } from "#/server/list-functions";
import { loadPoolTodos } from "#/server/talent-functions";
import { HomeScreen } from "./-components/home-screen";
import { useCommit } from "./-lib/commit";
import { useLocalDay } from "./-lib/local-day";

/**
 * 首页：开一次新的搜索。地址上的 `mode` 说开哪一种，对话是默认、不写；查询理解
 * 没配置时只有关键词。最近搜索和导航栏读的是同一份（`-lib/recents.tsx`）。
 */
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
			context.user.poolAccess === "operate"
				? loadPoolTodos({ data: { today } })
				: null,
		]);
		return { today: todos ? today : undefined, todos, lists };
	},
	component: Home,
});

function Home() {
	// 提交放在路由这一层，界面组件不碰 router，tests/product-copy.test.tsx 才能直出它
	const { commit, error } = useCommit();
	const { understanding, user } = useLoaderData({ from: "__root__" });
	const { mode, pool } = Route.useSearch();
	const scopedPool = user?.poolAccess === "none" ? undefined : pool;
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
