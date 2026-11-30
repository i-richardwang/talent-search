import { useEffect, useEffectEvent, useState } from "react";
import type { OrgNode } from "#/lib/org";

type DirectoryResult =
	| { tree: OrgNode[]; error?: never }
	| { tree: null; error: string };

/** 组织目录随表单会话取用。换请求或卸载后，先前的结果不再生效。 */
export function useOrganizationDirectory(
	load: () => Promise<OrgNode[]>,
	eager = true,
) {
	const [attempt, setAttempt] = useState(eager ? 1 : 0);
	const [completed, setCompleted] = useState<{
		attempt: number;
		result: DirectoryResult;
	}>();
	const read = useEffectEvent(load);

	useEffect(() => {
		if (!attempt) return;
		let current = true;
		void read().then(
			(tree) => {
				if (current) setCompleted({ attempt, result: { tree } });
			},
			() => {
				if (current)
					setCompleted({
						attempt,
						result: { tree: null, error: "组织目录未能加载，请重试" },
					});
			},
		);
		return () => {
			current = false;
		};
	}, [attempt]);

	const result = completed?.attempt === attempt ? completed.result : undefined;
	return {
		request: () => setAttempt((current) => current || 1),
		picker: {
			tree: result?.tree ?? null,
			error: result?.error,
			onRetry: () => setAttempt((current) => current + 1),
		},
	};
}
