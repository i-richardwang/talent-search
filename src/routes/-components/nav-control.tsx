import { PanelLeftCloseIcon, PanelLeftOpenIcon } from "lucide-react";
import { createContext, use, useEffect, useEffectEvent } from "react";
import { ActionIcon } from "#/components/ui/action-icon";
import { AppNavDrawerClose, DOCKED_NAV } from "#/components/ui/app-layout";
import { matchesHotkey } from "#/components/ui/hotkey";
import type { NavPrefs } from "../-lib/nav-prefs";

const TOGGLE_NAV_KEYS = "mod+[";

interface NavControl {
	openDrawer: () => void;
	openCommand: () => void;
	docked: boolean;
	canDockAssistant: boolean;
	expanded: boolean;
	toggle: () => void;
	prefs: NavPrefs;
	setPrefs: (patch: Partial<NavPrefs>) => void;
	openAllRecents: () => void;
}

export const NavControlContext = createContext<NavControl | null>(null);
export const InDrawer = createContext<(() => void) | null>(null);

export function useNavHotkey(toggle: () => void) {
	const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
		if (!matchesHotkey(event, TOGGLE_NAV_KEYS)) return;
		if (!matchMedia(DOCKED_NAV).matches) return;
		event.preventDefault();
		toggle();
	});
	useEffect(() => {
		addEventListener("keydown", onKeyDown);
		return () => removeEventListener("keydown", onKeyDown);
	}, []);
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
