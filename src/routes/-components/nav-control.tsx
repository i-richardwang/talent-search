import { PanelLeftCloseIcon, PanelLeftOpenIcon } from "lucide-react";
import { createContext, use, useEffect, useSyncExternalStore } from "react";
import { ActionIcon } from "#/components/ui/action-icon";
import { AppNavDrawerClose } from "#/components/ui/app-layout";
import type { NavPrefs } from "../-lib/nav-prefs";

const TOGGLE_NAV_KEYS = "mod+[";

/** 对应 Tailwind lg 断点：宽屏常驻导航，窄屏收入抽屉。 */
const DOCKED_NAV = "(width >= 64rem)";

const subscribeDocked = (onChange: () => void) => {
	const list = matchMedia(DOCKED_NAV);
	list.addEventListener("change", onChange);
	return () => list.removeEventListener("change", onChange);
};

export function useNavDocked() {
	return useSyncExternalStore(
		subscribeDocked,
		() => matchMedia(DOCKED_NAV).matches,
		() => false,
	);
}

interface NavControl {
	openDrawer: () => void;
	openCommand: () => void;
	expanded: boolean;
	toggle: () => void;
	prefs: NavPrefs;
	setPrefs: (patch: Partial<NavPrefs>) => void;
	openAllRecents: () => void;
}

export const NavControlContext = createContext<NavControl | null>(null);
export const InDrawer = createContext<(() => void) | null>(null);

export function useNavHotkey(toggle: () => void) {
	useEffect(() => {
		const apple = /mac|iphone|ipod|ipad|ios/i.test(navigator.userAgent);
		const onKeyDown = (event: KeyboardEvent) => {
			const mod = apple ? event.metaKey : event.ctrlKey;
			if (!mod || event.shiftKey || event.altKey) return;
			if (event.code !== "BracketLeft") return;
			if (!matchMedia(DOCKED_NAV).matches) return;
			event.preventDefault();
			toggle();
		};
		addEventListener("keydown", onKeyDown);
		return () => removeEventListener("keydown", onKeyDown);
	}, [toggle]);
}

export function useNavControl() {
	return use(NavControlContext);
}

export function ToggleNavButton({ className }: { className?: string }) {
	const control = useNavControl();
	const closeDrawer = use(InDrawer);
	if (closeDrawer) return <AppNavDrawerClose onClose={closeDrawer} />;
	if (!control) return null;
	const label = control.expanded ? "收起导航栏" : "展开导航栏";
	return (
		<ActionIcon
			aria-label={label}
			className={className}
			icon={control.expanded ? PanelLeftCloseIcon : PanelLeftOpenIcon}
			onClick={control.toggle}
			size="header"
			title={label}
			tooltipProps={{ hotkey: TOGGLE_NAV_KEYS, placement: "bottom" }}
		/>
	);
}
