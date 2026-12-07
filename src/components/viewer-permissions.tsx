import { createContext, use } from "react";
import { type Abilities, abilitiesOf } from "#/lib/auth";

export function permissionsFor(
	user: {
		id: string;
		admin: boolean;
		touchAssist: boolean;
		abilities: Abilities;
	} | null,
) {
	return {
		abilities: user?.abilities ?? abilitiesOf(null),
		assist: user?.touchAssist === true,
		admin: user?.admin === true,
		viewerId: user?.id ?? null,
	};
}

export const ViewerPermissions = createContext(permissionsFor(null));

export function useViewerPermissions() {
	return use(ViewerPermissions);
}
