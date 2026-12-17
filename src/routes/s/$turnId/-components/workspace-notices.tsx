import type { ReactNode, Ref } from "react";
import type { AttemptFault } from "#/capabilities/search/attempt-fault";
import type { Incomplete } from "#/capabilities/search/empty";
import type { Keywords } from "#/capabilities/search/keywords";
import type { Facets } from "#/capabilities/search/result";
import { useDeployment } from "#/components/deployment-context";
import { KeywordBar, type KeywordBarHandle } from "#/components/keyword-bar";
import type { Condition } from "#/kernel/search/condition";
import type { QueryCondition } from "#/kernel/search/query";
import { filterFields, textFilters } from "../-lib/filters";
import type { View } from "../-lib/view-params";
import { IncompleteNotice, NotCompleted } from "./completeness";
import { Earlier } from "./earlier";
import { FilterBar } from "./filter-bar";
import { QueryChips } from "./query-chips";

type ConditionsRow =
	| {
			mode: "conversation";
			list: readonly QueryCondition[];
			onRevise: (conditions: QueryCondition[]) => boolean | Promise<boolean>;
	  }
	| {
			mode: "keyword";
			keywords: Keywords | null;
			onSearch: (conditions: Condition[]) => boolean | Promise<boolean>;
			bar?: Ref<KeywordBarHandle>;
	  };

export function WorkspaceNotices({
	assistant,
	earlier,
	latestId,
	turnId,
	incomplete,
	onContinue,
	notCompleted,
	conditions,
	facets,
	view,
	onViewChange,
}: {
	assistant?: ReactNode;
	earlier: boolean;
	latestId: string;
	turnId: string;
	incomplete: Incomplete | null;
	onContinue?: () => unknown;
	notCompleted: { fault: AttemptFault; onRetry: () => unknown } | null;
	conditions: ConditionsRow;
	facets: Facets;
	view: View;
	onViewChange: (next: Partial<View>) => void;
}) {
	const { modules } = useDeployment();
	const fields = filterFields(facets, view, modules);
	const texts = textFilters(view);
	const filtering =
		fields.some((f) => f.options.length > 0) || texts.length > 0;

	const hasConditions =
		conditions.mode === "conversation" ? conditions.list.length > 0 : true;

	return (
		<>
			{earlier && <Earlier latestId={latestId} />}
			{assistant}
			{notCompleted ? (
				<NotCompleted {...notCompleted} />
			) : (
				incomplete && (
					<IncompleteNotice incomplete={incomplete} onContinue={onContinue} />
				)
			)}
			{(hasConditions || filtering) && (
				<div className="flex flex-col gap-2.5">
					{conditions.mode === "conversation" ? (
						conditions.list.length > 0 && (
							<QueryChips
								conditions={conditions.list}
								onChange={conditions.onRevise}
							/>
						)
					) : (
						<KeywordBar
							initial={conditions.keywords ?? undefined}
							key={turnId}
							onSearch={conditions.onSearch}
							ref={conditions.bar}
						/>
					)}
					{filtering && (
						<FilterBar
							fields={fields}
							onChange={onViewChange}
							textFilters={texts}
						/>
					)}
				</div>
			)}
		</>
	);
}
