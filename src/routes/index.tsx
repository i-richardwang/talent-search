import { createFileRoute, useLoaderData } from "@tanstack/react-router";
import { loadPoolTodos } from "#/server/talent-functions";
import { HomeScreen } from "./-components/home-screen";
import { useCommit } from "./-lib/commit";

/**
 * 首页：开一次新的搜索。地址上的 `mode` 说开哪一种，对话是默认、不写；查询理解
 * 没配置时只有关键词。最近搜索和导航栏读的是同一份（`-lib/recents.tsx`）。
 */
export const Route = createFileRoute("/")({
	validateSearch: (search: Record<string, unknown>): { mode?: "keyword" } =>
		search.mode === "keyword" ? { mode: "keyword" } : {},
	loader: ({ context }) =>
		context.user?.poolAccess === "operate" ? loadPoolTodos() : null,
	component: Home,
});

function Home() {
	// 提交放在路由这一层，界面组件不碰 router，tests/product-copy.test.tsx 才能直出它
	const { commit, error } = useCommit();
	const { understanding } = useLoaderData({ from: "__root__" });
	const { mode } = Route.useSearch();
	return (
		<HomeScreen
			todos={Route.useLoaderData()}
			asked={mode}
			error={error}
			onQuery={commit}
			understanding={understanding}
		/>
	);
}
