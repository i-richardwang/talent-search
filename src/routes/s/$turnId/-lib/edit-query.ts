import { useNavigate } from "@tanstack/react-router";
import { useCallback, useRef, useState } from "react";
import type { KeywordBarHandle } from "#/components/keyword-bar";
import type { QueryBarHandle } from "#/components/query-bar";
import type { Composer } from "../../../-components/mode-select";
import type { View } from "./view-params";

export function useCloseDetail(turnId: string, view: View) {
	const navigate = useNavigate();
	return useCallback(
		() =>
			navigate({
				to: "/s/$turnId",
				params: { turnId },
				search: view,
				replace: true,
			}),
		[navigate, turnId, view],
	);
}

export function useEditQuery({
	turnId,
	composer: by,
	wide,
	open,
	closeDetail,
}: {
	turnId: string;
	composer: Composer;
	wide: boolean;
	open: boolean;
	closeDetail: () => Promise<void>;
}) {
	const composer = useRef<QueryBarHandle>(null);
	const keywordBar = useRef<KeywordBarHandle>(null);
	const [threadOpen, setThreadOpen] = useState(false);
	const [prompt, setPrompt] = useState<{
		turnId: string;
		text: string;
	} | null>(null);
	const editQuery = useCallback(
		async (example?: string) => {
			if (by === "keyword") {
				keywordBar.current?.focus();
				return;
			}
			if (example) setPrompt({ turnId, text: example });
			if (!wide) {
				setThreadOpen(true);
				return;
			}
			if (open) await closeDetail();
			composer.current?.focus();
		},
		[turnId, by, wide, open, closeDetail],
	);
	return {
		composer,
		editQuery,
		keywordBar,
		setThreadOpen,
		threadOpen,
		example: prompt?.turnId === turnId ? prompt.text : null,
	};
}
