import { useEffect, useEffectEvent, useState } from "react";
import type { RankedResult, SearchOutcome } from "#/kernel/search/result";

export type PersonMatch = Pick<RankedResult, "verification" | "evidence">;

/** 打开的人排到已加载范围以外时单独取依据。同一筛选里保留上次结果，切换筛选后不沿用。 */
export function usePersonMatch({
	scope,
	personId,
	search,
	load,
}: {
	/** 哪次搜索、哪组筛选。 */
	scope: string;
	personId: string;
	search: SearchOutcome | null;
	load: () => Promise<PersonMatch | null>;
}): PersonMatch | undefined {
	const [known, setKnown] = useState<{
		scope: string;
		personId: string;
		match: PersonMatch | null;
	}>();
	const ranked = search?.order === "evidence" ? search : null;
	const listed = ranked?.results.find((r) => r.person.personId === personId);
	const fetchOne = useEffectEvent(load);
	useEffect(() => {
		if (!ranked) return;
		if (listed) return setKnown({ scope, personId, match: listed });
		let stale = false;
		fetchOne().then(
			(match) => {
				if (!stale) setKnown({ scope, personId, match });
			},
			() => {},
		);
		return () => {
			stale = true;
		};
	}, [scope, personId, ranked, listed]);
	if (!ranked) return undefined;
	if (listed) return listed;
	if (known?.scope !== scope || known.personId !== personId) return undefined;
	return known.match ?? undefined;
}
