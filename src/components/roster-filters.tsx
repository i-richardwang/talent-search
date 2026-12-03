import { TOUCH_INTENTS } from "#/ingestion/touch";
import {
	INTENT_UNKNOWN,
	NO_FOLLOW_UP,
	STATUS_FIELD,
} from "#/lib/person-status";
import { MEMBER_STAGES, type MemberStage } from "#/lib/sourcing-list";
import type { FollowFilter, IntentFilter } from "#/lib/talent-pool";
import { usePoolPermissions } from "./pool-permissions";
import { type FilterOption, FilterSelect } from "./ui/filter-button";

/* 人员名单上方的筛选和排序：人才池、寻访清单、我的跟进共用同一套维度名和取值。 */

export const INTENT_FILTER_OPTIONS: readonly FilterOption<IntentFilter | "">[] =
	[
		{ value: "", label: "不限" },
		...INTENT_UNKNOWN.map((v) => ({ value: v, label: v })),
		...TOUCH_INTENTS.map((v) => ({ value: v, label: v })),
	];

export const FOLLOW_FILTER_OPTIONS: readonly FilterOption<FollowFilter | "">[] =
	[
		{ value: "", label: "不限" },
		{ value: "due", label: "今天及逾期" },
		{ value: "week", label: "7 天内" },
		{ value: "unset", label: NO_FOLLOW_UP },
	];

export const STAGE_FILTER_OPTIONS: readonly FilterOption<MemberStage | "">[] = [
	{ value: "", label: "不限" },
	...MEMBER_STAGES.map((v) => ({ value: v, label: v })),
];

export const FOLLOW_SORT_OPTIONS: readonly FilterOption<
	"follow" | "recent" | "name"
>[] = [
	{ value: "follow", label: `${STATUS_FIELD.nextFollowUp}从早到晚` },
	{ value: "recent", label: `${STATUS_FIELD.lastTouched}从近到远` },
	{ value: "name", label: "姓名" },
];

/** 跟进人：全部、我、未分配，再是名单里出现的同事。只读账号没有「我」这一项。 */
export function OwnerFilter({
	owners,
	value,
	onChange,
}: {
	owners: readonly { id: string; name: string }[];
	value?: string;
	onChange: (owner: string | undefined) => void;
}) {
	const { operate, viewerId } = usePoolPermissions();
	return (
		<FilterSelect
			label={STATUS_FIELD.owner}
			onChange={(v) => onChange(v || undefined)}
			options={[
				{ value: "", label: `全部${STATUS_FIELD.owner}` },
				...(operate ? [{ value: "mine", label: "我" }] : []),
				{ value: "unassigned", label: "未分配" },
				...owners
					.filter((o) => !operate || o.id !== viewerId)
					.map((o) => ({ value: o.id, label: o.name })),
			]}
			value={value ?? ""}
		/>
	);
}
