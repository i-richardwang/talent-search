import { useEffect, useReducer, useState } from "react";
import { pruneDraft } from "../shared/source";
import type { Draft } from "../shared/tokens/draft";
import { editHistory } from "../shared/tokens/history";
import { loadSession, MAX_SCHEMES, type Scheme, saveSession } from "./storage";

export function useDraftSession() {
	const [session] = useState(loadSession);
	const [history, dispatch] = useReducer(editHistory, {
		future: [],
		past: [],
		present: pruneDraft(session.draft),
	});
	const draft = history.present;
	const [schemes, setSchemes] = useState<Scheme[]>(session.schemes);
	const [storageFailed, setStorageFailed] = useState(false);

	useEffect(() => {
		setStorageFailed(!saveSession({ draft, schemes }));
	}, [draft, schemes]);

	return {
		canRedo: history.future.length > 0,
		canUndo: history.past.length > 0,
		deleteScheme: (id: string) =>
			setSchemes(schemes.filter((scheme) => scheme.id !== id)),
		draft,
		edit: (next: Draft) => dispatch({ draft: next, type: "edit" }),
		loadScheme: (scheme: Scheme) =>
			dispatch({ draft: pruneDraft(scheme.draft), type: "edit" }),
		redo: () => dispatch({ type: "redo" }),
		saveScheme: (name: string) =>
			setSchemes(
				[
					{
						draft,
						id: crypto.randomUUID(),
						name,
						savedAt: new Date().toISOString(),
					},
					...schemes,
				].slice(0, MAX_SCHEMES),
			),
		schemes,
		storageFailed,
		undo: () => dispatch({ type: "undo" }),
	};
}

export type DraftSession = ReturnType<typeof useDraftSession>;
