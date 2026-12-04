import { NAV_WIDTH } from "#/components/ui/app-layout";

/** 根路由 loader（__root.tsx）按此 cookie 名读取首屏导航状态。 */
export const NAV_COOKIE = "nav";

export type NavPrefs = {
	width: number;
	collapsed: boolean;
	folded: string[];
};

export function navPrefsOf(raw: string | undefined): NavPrefs {
	const params = new URLSearchParams(raw ?? "");
	const width = Number(params.get("w"));
	return {
		collapsed: params.get("c") === "1",
		folded: (params.get("g") ?? "").split(",").filter(Boolean),
		width:
			params.has("w") && Number.isFinite(width)
				? Math.min(Math.max(Math.round(width), NAV_WIDTH.min), NAV_WIDTH.max)
				: NAV_WIDTH.default,
	};
}

function serialize(prefs: NavPrefs): string {
	return new URLSearchParams({
		c: prefs.collapsed ? "1" : "0",
		g: prefs.folded.join(","),
		w: String(prefs.width),
	}).toString();
}

export function writeNavPrefs(prefs: NavPrefs) {
	// biome-ignore lint/suspicious/noDocumentCookie: 服务端直出要读到它，只能是 cookie
	document.cookie = `${NAV_COOKIE}=${encodeURIComponent(serialize(prefs))}; path=/; max-age=31536000; samesite=lax`;
}
