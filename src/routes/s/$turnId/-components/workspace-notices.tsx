import { PlusIcon } from "lucide-react";
import { type ReactNode, type Ref, useState } from "react";
import { useDeployment } from "#/components/deployment-context";
import { KeywordBar, type KeywordBarHandle } from "#/components/keyword-bar";
import { Button } from "#/components/ui/button";
import { CONDITION_MAX, type QueryCondition } from "#/kernel/search/query";
import type { Facets } from "#/kernel/search/result";
import { appended, sameConditions } from "#/kernel/search/spec";
import { filterFields, textFilters } from "../-lib/filters";
import type { View } from "../-lib/view-params";
import { Earlier } from "./earlier";
import { FilterBar } from "./filter-bar";
import { QueryChips } from "./query-chips";

type Conditions = {
	list: readonly QueryCondition[];
	onRevise: (next: QueryCondition[]) => boolean | Promise<boolean>;
	/** 不能用一句话说时，关键词栏一直摆着；能说时点「添加条件」才展开。 */
	keywordOnly: boolean;
	bar?: Ref<KeywordBarHandle>;
};

export function WorkspaceNotices({
	assistant,
	earlier,
	latestId,
	turnId,
	conditions,
	facets,
	view,
	onViewChange,
}: {
	assistant?: ReactNode;
	earlier: boolean;
	latestId: string;
	turnId: string;
	/** 这句话还没理解完时没有条件可改，为 null。 */
	conditions: Conditions | null;
	facets: Facets | null;
	view: View;
	onViewChange: (next: Partial<View>) => void;
}) {
	const { modules } = useDeployment();
	const fields = filterFields(facets, view, modules);
	const texts = textFilters(view);
	const filtering =
		fields.some((f) => f.options.length > 0) || texts.length > 0;

	return (
		<>
			{earlier && <Earlier latestId={latestId} />}
			{assistant}
			{(conditions || filtering) && (
				<div className="flex flex-col gap-2.5">
					{conditions && <ConditionsRow key={turnId} {...conditions} />}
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

/** 换了一轮就重新挂载：加完条件，填写框收起。 */
function ConditionsRow({ list, onRevise, keywordOnly, bar }: Conditions) {
	const [adding, setAdding] = useState(false);
	return (
		<>
			<QueryChips conditions={list} onChange={onRevise}>
				{!keywordOnly && (
					<Button
						aria-expanded={adding}
						icon={PlusIcon}
						onClick={() => setAdding((open) => !open)}
						size="small"
						type="text-secondary"
					>
						添加条件
					</Button>
				)}
			</QueryChips>
			{(keywordOnly || adding) && (
				<KeywordBar
					autoFocus={adding}
					onSearch={(added) => {
						const next = appended(list, added);
						if (!sameConditions(list, next)) return onRevise(next);
						setAdding(false);
						return true;
					}}
					ref={bar}
					room={CONDITION_MAX - list.length}
				/>
			)}
		</>
	);
}
