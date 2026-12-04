import { useNavigate } from "@tanstack/react-router";
import { useRef, useState } from "react";
import type { QueryInput } from "#/search/spec";
import { commitTurn } from "#/server/functions";
import { useRecents } from "./recents";

export const COMMIT_FAILED = "没能提交这次搜索，请重试。";

export function useCommit() {
	const navigate = useNavigate();
	const { reload } = useRecents();
	// 串行提交，防止并发写入导致旧响应覆盖新结果
	const inFlight = useRef(false);
	const [error, setError] = useState<string | null>(null);

	const commit = async (
		input: QueryInput,
		opts: { from?: string; pool?: string } = {},
	) => {
		if (inFlight.current) return false;
		inFlight.current = true;
		setError(null);
		try {
			const { turnId } = await commitTurn({
				data: { from: opts.from, input },
			});
			await navigate({
				to: "/s/$turnId",
				params: { turnId },
				search: opts.pool ? { pool: [opts.pool] } : {},
			});
			void reload();
			return true;
		} catch {
			setError(COMMIT_FAILED);
			return false;
		} finally {
			inFlight.current = false;
		}
	};

	return { error, commit };
}
