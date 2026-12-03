import { KanbanIcon, TableIcon } from "lucide-react";
import {
	FOLLOW_FILTER_OPTIONS,
	INTENT_FILTER_OPTIONS,
	OwnerFilter,
	STAGE_FILTER_OPTIONS,
} from "#/components/roster-filters";
import { type FilterOption, FilterSelect } from "#/components/ui/filter-button";
import { SearchBar } from "#/components/ui/search-bar";
import { ToggleGroup } from "#/components/ui/toggle-group";
import { STATUS_FIELD } from "#/lib/person-status";
import type { ListSort } from "#/lib/sourcing-list";
import { useSearchDraft } from "#/routes/-components/admin-page";
import type { ListSearch } from "../-lib/list-search";

const SORT_OPTIONS: readonly FilterOption<ListSort>[] = [
	{ value: "added", label: "最近加入" },
	{ value: "follow", label: `${STATUS_FIELD.nextFollowUp}从早到晚` },
	{ value: "recent", label: `${STATUS_FIELD.lastTouched}从近到远` },
];

const TALENT_TYPE_OPTIONS: readonly FilterOption<
	"" | "在职员工" | "外部候选人"
>[] = [
	{ value: "", label: "不限" },
	{ value: "在职员工", label: "在职员工" },
	{ value: "外部候选人", label: "外部候选人" },
];

const VIEW_OPTIONS = [
	{ value: "table" as const, icon: TableIcon, title: "表格" },
	{ value: "board" as const, icon: KanbanIcon, title: "看板" },
];

/**
 * 清单名单上方的筛选、找人、排序和视图切换。清单里既有员工又有外部候选人时才有人才类型；
 * 有外部候选人时才有跟进人、意向、下次跟进和排序。
 */
export function ListFilters({
	listId,
	search,
	owners,
	mixed,
	external,
	onChange,
}: {
	listId: string;
	search: ListSearch;
	owners: readonly { id: string; name: string }[];
	/** 员工和外部候选人都有。 */
	mixed: boolean;
	/** 有外部候选人，且没筛成只看员工。 */
	external: boolean;
	onChange: (patch: Partial<ListSearch>) => void;
}) {
	const [needle, setNeedle] = useSearchDraft(search.q ?? "", listId);
	return (
		<div className="flex flex-wrap items-center gap-2">
			{(mixed || search.type) && (
				<FilterSelect
					label={STATUS_FIELD.talentType}
					onChange={(v) => {
						const type = v || undefined;
						const employees = type === "在职员工";
						onChange({
							follow: employees ? undefined : search.follow,
							intent: employees ? undefined : search.intent,
							owner: employees ? undefined : search.owner,
							type,
						});
					}}
					options={TALENT_TYPE_OPTIONS}
					value={search.type ?? ""}
				/>
			)}
			<FilterSelect
				label={STATUS_FIELD.stage}
				onChange={(v) => onChange({ stage: v || undefined })}
				options={STAGE_FILTER_OPTIONS}
				value={search.stage ?? ""}
			/>
			{external && (
				<>
					<OwnerFilter
						onChange={(owner) => onChange({ owner })}
						owners={owners}
						value={search.owner}
					/>
					<FilterSelect
						label={STATUS_FIELD.intent}
						onChange={(v) => onChange({ intent: v || undefined })}
						options={INTENT_FILTER_OPTIONS}
						value={search.intent ?? ""}
					/>
					<FilterSelect
						label={STATUS_FIELD.nextFollowUp}
						onChange={(v) => onChange({ follow: v || undefined })}
						options={FOLLOW_FILTER_OPTIONS}
						value={search.follow ?? ""}
					/>
				</>
			)}
			<div className="ms-auto flex items-center gap-2">
				<SearchBar
					aria-label="在清单里找人"
					expandable
					onChange={setNeedle}
					onSearch={(q) => onChange({ q: q || undefined })}
					placeholder={
						external ? "姓名、公司、部门、岗位或备注" : "姓名、部门、岗位或备注"
					}
					value={needle}
				/>
				{external && (
					<FilterSelect
						label="排序"
						onChange={(v) => onChange({ sort: v === "added" ? undefined : v })}
						options={SORT_OPTIONS}
						value={search.sort ?? "added"}
					/>
				)}
				<ToggleGroup
					aria-label="看表格还是看板"
					onChange={(next) =>
						onChange({ view: next === "board" ? "board" : undefined })
					}
					options={VIEW_OPTIONS}
					value={search.view === "board" ? "board" : "table"}
				/>
			</div>
		</div>
	);
}
