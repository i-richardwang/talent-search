import { createContext, use } from "react";
import { type Abilities, abilitiesOf } from "#/kernel/auth";
import { ALL_MODULES } from "#/kernel/modules";

export function permissionsFor(
	user: {
		id: string;
		admin: boolean;
		touchAssist: boolean;
		copilot: boolean;
		abilities: Abilities;
	} | null,
) {
	return {
		abilities: user?.abilities ?? abilitiesOf(null, ALL_MODULES),
		assist: user?.touchAssist === true,
		copilot: user?.copilot === true,
		admin: user?.admin === true,
		viewerId: user?.id ?? null,
	};
}

export const ViewerPermissions = createContext(permissionsFor(null));

export function useViewerPermissions() {
	return use(ViewerPermissions);
}
