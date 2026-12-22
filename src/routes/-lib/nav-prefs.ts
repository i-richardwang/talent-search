import { NAV_WIDTH } from "#/components/ui/app-layout";

/** 根路由 loader（__root.tsx）按此 cookie 名读取首屏导航状态。 */
export const NAV_COOKIE = "nav";

export const ASSISTANT_WIDTH = { min: 340, max: 560, default: 380 };
export type NavPrefs = {
	assistantOpen: boolean;
	assistantWidth: number;
	width: number;
	collapsed: boolean;
	folded: string[];
};

export function navPrefsOf(raw: string | undefined): NavPrefs {
	const params = new URLSearchParams(raw ?? "");
	const assistant = Number(params.get("aw"));
	const width = Number(params.get("w"));
	return {
		assistantOpen: params.get("a") === "1",
		assistantWidth:
			params.has("aw") && Number.isFinite(assistant)
				? Math.min(
						ASSISTANT_WIDTH.max,
						Math.max(ASSISTANT_WIDTH.min, Math.round(assistant)),
					)
				: ASSISTANT_WIDTH.default,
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
		a: prefs.assistantOpen ? "1" : "0",
		aw: String(prefs.assistantWidth),
		c: prefs.collapsed ? "1" : "0",
		g: prefs.folded.join(","),
		w: String(prefs.width),
	}).toString();
}

export function writeNavPrefs(prefs: NavPrefs) {
	// biome-ignore lint/suspicious/noDocumentCookie: 服务端直出要读到它，只能是 cookie
	document.cookie = `${NAV_COOKIE}=${encodeURIComponent(serialize(prefs))}; path=/; max-age=31536000; samesite=lax`;
}

const CANVAS_MIN = 420;

type Shape = Pick<NavPrefs, "assistantOpen" | "collapsed" | "width">;

function assistantBudget(shellWidth: number, docked: boolean, prefs: Shape) {
	const navUsed = docked && !prefs.collapsed ? prefs.width : 0;
	const available = shellWidth - navUsed - CANVAS_MIN;
	return {
		canDockAssistant: docked && available >= ASSISTANT_WIDTH.min,
		assistantMaxWidth: Math.max(
			ASSISTANT_WIDTH.min,
			Math.min(ASSISTANT_WIDTH.max, available),
		),
	};
}

/**
 * 由窗口宽度和记住的偏好算出此刻怎么摆。导航与助手放不下时导航暂时收起，
 * 偏好本身不改，窗口变宽或助手关掉后导航自己回来。
 */
export function shellLayout(shellWidth: number, docked: boolean, prefs: Shape) {
	const asked = assistantBudget(shellWidth, docked, prefs);
	const folded = assistantBudget(shellWidth, docked, {
		...prefs,
		collapsed: true,
	});
	const tight =
		docked &&
		prefs.assistantOpen &&
		!prefs.collapsed &&
		!asked.canDockAssistant &&
		folded.canDockAssistant;
	return {
		navCollapsed: prefs.collapsed || tight,
		...(tight ? folded : asked),
	};
}

/** 展开或收起导航要改的偏好：和助手放不下时，展开导航就让助手让位。 */
export function navToggled(
	expand: boolean,
	shellWidth: number,
	docked: boolean,
	prefs: Shape,
): Partial<NavPrefs> {
	if (!expand) return { collapsed: true };
	const fits = assistantBudget(shellWidth, docked, {
		...prefs,
		collapsed: false,
	}).canDockAssistant;
	return docked && prefs.assistantOpen && !fits
		? { assistantOpen: false, collapsed: false }
		: { collapsed: false };
}
