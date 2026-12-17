export { useNavDocked } from "#/components/ui/app-layout";

import { PanelLeftCloseIcon, PanelLeftOpenIcon } from "lucide-react";
import { createContext, use, useEffect } from "react";
import { ActionIcon } from "#/components/ui/action-icon";
import { AppNavDrawerClose, DOCKED_NAV } from "#/components/ui/app-layout";
import type { NavPrefs } from "../-lib/nav-prefs";

const TOGGLE_NAV_KEYS = "mod+[";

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
