import {
	createMemoryHistory,
	createRootRoute,
	createRoute,
	createRouter,
	RouterProvider,
} from "@tanstack/react-router";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";

export async function routed(
	component: () => ReactNode,
	{
		path = "/",
		url = path,
		validateSearch,
	}: {
		path?: string;
		url?: string;
		validateSearch?: (search: Record<string, unknown>) => object;
	} = {},
): Promise<string> {
	const root = createRootRoute();
	const page = createRoute({
		getParentRoute: () => root,
		path,
		validateSearch,
		component,
	});
	const router = createRouter({
		routeTree: root.addChildren([page]),
		history: createMemoryHistory({ initialEntries: [url] }),
	});
	await router.load();
	return renderToStaticMarkup(<RouterProvider router={router} />);
}
