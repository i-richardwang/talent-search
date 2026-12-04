import {
	type CatalogModule,
	type CatalogPage,
	catalog,
	pageById,
} from "./catalog";

export type Route =
	| { kind: "overview" }
	| { kind: "module"; module: CatalogModule }
	| { kind: "page"; page: CatalogPage }
	| { kind: "notFound" };

export const href = {
	module: (module: CatalogModule) => `#/${module.id}`,
	overview: "#/",
	page: (page: CatalogPage) => `#/${page.id}`,
};

export function resolveRoute(hash: string): Route {
	const path = hash.replace(/^#\/?/, "").replace(/\/$/, "");
	if (!path) return { kind: "overview" };
	const module = catalog.find((item) => item.id === path);
	if (module) return { kind: "module", module };
	const page = pageById(path);
	return page ? { kind: "page", page } : { kind: "notFound" };
}

export const routeTitle = (route: Route) =>
	route.kind === "overview"
		? "设计系统"
		: route.kind === "module"
			? route.module.title
			: route.kind === "page"
				? route.page.title
				: "页面不存在";
