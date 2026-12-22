import { useEffect, useEffectEvent, useState } from "react";
import type { RankedResult, SearchOutcome } from "#/kernel/search/result";

export type PersonMatch = Pick<RankedResult, "verification" | "evidence">;

/**
 * 打开着的人在这次搜索里的结论与依据。名单里有他就用那一行；他排到了没加载的后面，
 * 或重新核验后换到了另一份名单，就单独取他一个人的，不重取名单，也不重取档案。
 * 名单每次更新后跟着重取；取到之前先留着上一次的，免得内容闪没。换了筛选不留：那是按另一组经历下的结论。
 */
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
