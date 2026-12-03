import { Link } from "@tanstack/react-router";
import { UserRoundIcon } from "lucide-react";
import { IntentTag } from "#/components/person-status";
import { usePoolPermissions } from "#/components/pool-permissions";
import { Button } from "#/components/ui/button";
import { Checkbox, CheckboxGroup } from "#/components/ui/checkbox";
import { Icon } from "#/components/ui/icon";
import {
	ListView,
	ListViewHeader,
	ListViewLink,
	ListViewRow,
} from "#/components/ui/list";
import { Skeleton } from "#/components/ui/skeleton";
import { Text } from "#/components/ui/text";
import { Tooltip } from "#/components/ui/tooltip";
import {
	intentOf,
	ownerLabel,
	roleLine,
	STATUS_FIELD,
} from "#/lib/person-status";
import { cn } from "#/lib/utils";
import type { QueryCondition } from "#/search/query";
import type { SearchOutcome } from "#/search/result";
import type { SearchSpec } from "#/search/spec";
import { RESULT_PAGE } from "#/search/weights";
import type { AttemptFault, SearchMode } from "#/server/turn";
import { useDelayed } from "../../../-lib/delayed";
import type { ListWait } from "../-lib/nav-phase";
import type { Picks } from "../-lib/picks";
import { reachOf, type View } from "../-lib/view-params";
import { ClaimProgress, ClaimRow } from "./claim-evidence";
import { PickDock } from "./pick-dock";
import { ListFailed, NoResults, ResultHeader } from "./result-state";

/** 占位几行：一屏名单的高度，回来的名单从同一处接着排。 */
const SKELETON_ROWS = 6;

/** 名单一行的占位，留白与真的一行相同。 */
function RowSkeleton() {
	return (
		<ListViewRow aria-hidden="true">
			<div className="flex items-center gap-2">
				<Skeleton.Text className="w-auto shrink-0" size="sm" width="4em" />
				<Skeleton.Text className="min-w-0 flex-1" size="xs" width="40%" />
			</div>
			<Skeleton.Text className="mt-1" size="xs" width="48%" />
		</ListViewRow>
	);
}

export function ResultList({
	outcome,
	personId,
	wait,
	canMore,
	growing,
	onAll,
	onMore,
	spec,
	mode,
	turnId,
	root,
	onChange,
	onReviseQuery,
	onEditQuery,
	onSay,
	onContinue,
	picks,
	failure,
}: {
	outcome: SearchOutcome;
	personId: string | undefined;
	/** 在等什么；null 是名单已经就位。 */
	wait: ListWait | null;
	canMore: boolean;
	growing: boolean;
	onAll: () => void;
	onMore: () => void;
	spec: SearchSpec;
	/** 这次搜索是对话还是关键词：空态的下一步说法不一样。 */
	mode: SearchMode;
	turnId: string;
	root?: string;
	onChange: (next: Partial<View>) => void;
	onReviseQuery: (next: QueryCondition[]) => unknown;
	/** 光标进输入框，对话的输入框换上示范说法；没有地方可写时不给。 */
	onEditQuery?: (example?: string) => void;
	/** 替 HR 对 AI 说一句话；没配 AI 服务时不给。 */
	onSay?: (text: string) => unknown;
	/** 名单还没列全时条件不变接着找；不给就没有这一步。 */
	onContinue?: () => unknown;
	picks: Picks;
	/** AI 没处理成、名单上又没有人：名单停在这里，说出哪个环节出了问题；没有出错为 null。 */
	failure: { fault: AttemptFault; onRetry: () => unknown } | null;
}) {
	const { results, claims, order, total } = outcome;
	const reach = reachOf(total);
	// 还在补人的名单上一个人都没有时也画占位：说「没有这样的人」还太早
	const unsettled =
		wait?.list === "skeleton" ||
		(wait?.list === "keep" && results.length === 0);
	const skeleton = useDelayed(unsettled);
	// 等占位的那 200 毫秒里旧名单原样留着；没有旧名单时只有表头，空态不抢先闪出来
	const blank = skeleton || (unsettled && results.length === 0);

	const head = (
		<ListViewHeader
			pick={
				<Tooltip title={`全选这 ${results.length} 人`}>
					<Checkbox
						aria-label={`全选这 ${results.length} 人`}
						disabled={blank}
						parent
						size={18}
					/>
				</Tooltip>
			}
		>
			<ResultHeader order={order} total={total} wait={wait} />
		</ListViewHeader>
	);

	// 按人排的名单没有主张，一行只有姓名和岗位
	const evidenced = claims.length > 0;
	// 必须的条件名单上人人都命中，几条里命中几条只在有加分条件时因人而异
	const graded = claims.some((claim) => claim.mode === "boost");
	const { viewerId } = usePoolPermissions();
	const rows = picks.rows.map(({ person: e, lines }) => {
		const current = e.personId === personId;
		const intent = intentOf(e);
		// 第一行写这个人现在在哪：员工是部门、岗位和职级，外部候选人是最近一份工作
		const external = e.talentType === "外部候选人";
		const shown = external
			? { place: e.recentCompany, title: e.recentTitle }
			: undefined;
		const position = roleLine(e);
		// 跟进人是别人时才写：撞上了要先问一声；是自己或没有人时不用提。窄屏让给岗位，详情里有
		const owner =
			intent && e.ownerId && e.ownerId !== viewerId
				? ownerLabel({ id: e.ownerId, name: e.ownerName }, viewerId)
				: null;
		return (
			<ListViewRow
				className={cn("scroll-my-12", wait?.list === "dim" && "opacity-60")}
				current={current}
				data-person-id={e.personId}
				extra={graded && <ClaimProgress lines={lines} name={e.name} />}
				key={e.personId}
				pick={
					<Checkbox
						aria-label={`选择 ${e.name}`}
						onClick={(event) => {
							if (picks.pointAt(e.personId, event.shiftKey))
								event.preventBaseUIHandler();
						}}
						onPointerDown={(event) => {
							// 按着 Shift 按下时浏览器会把两次点击之间的字选中
							if (event.shiftKey) event.preventDefault();
						}}
						size={18}
						value={e.personId}
					/>
				}
			>
				<div className="flex items-center gap-2">
					<ListViewLink
						aria-current={current ? "page" : undefined}
						className="min-w-0 shrink-0"
						render={
							// 不预取：取一个人的详情会记一行「查看」，指针划过不算看过
							<Link
								params={{ turnId, personId: e.personId }}
								preload={false}
								replace
								search
								to="/s/$turnId/p/$personId"
							/>
						}
					>
						<Text ellipsis size="sm" weight="medium">
							{e.name}
						</Text>
					</ListViewLink>
					{intent && (
						<span className="flex shrink-0">
							<IntentTag intent={intent} />
						</span>
					)}
					<Text className="min-w-0" ellipsis size="xs" type="secondary">
						{position}
					</Text>
					{owner && (
						<Text
							className="ms-auto inline-flex shrink-0 items-center gap-1 max-sm:hidden"
							size="xs"
							title={`${STATUS_FIELD.owner}：${owner}`}
							type="tertiary"
						>
							<Icon aria-hidden icon={UserRoundIcon} />
							<span className="sr-only">{STATUS_FIELD.owner}：</span>
							{owner}
						</Text>
					)}
				</div>
				{evidenced && <ClaimRow lines={lines} shown={shown} />}
			</ListViewRow>
		);
	});

	const content = failure ? (
		<ListFailed fault={failure.fault} onRetry={failure.onRetry} />
	) : blank ? (
		<ListView aria-busy="true">
			{head}
			{skeleton &&
				Array.from({ length: SKELETON_ROWS }, (_, i) => (
					// biome-ignore lint/suspicious/noArrayIndexKey: 占位行只按位置区分
					<RowSkeleton key={i} />
				))}
		</ListView>
	) : outcome.empty ? (
		<div
			aria-busy={wait ? "true" : undefined}
			className={cn("transition-opacity", wait?.list === "dim" && "opacity-60")}
		>
			<NoResults
				mode={mode}
				onChange={onChange}
				onContinue={onContinue}
				onEditQuery={onEditQuery}
				onReviseQuery={onReviseQuery}
				onSay={onSay}
				reason={outcome.empty}
				spec={spec}
			/>
		</div>
	) : results.length > 0 ? (
		// 还在补人的名单照常可用，不算没就绪
		<div aria-busy={wait && wait.list !== "keep" ? "true" : undefined}>
			<ListView>
				{head}
				{rows}
			</ListView>
			{total > RESULT_PAGE && (
				<div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-2 py-3">
					<span className="text-fg-secondary text-xs">
						已显示 <b className="tabular-nums">{results.length}</b> 人
					</span>
					{canMore ? (
						<Button loading={growing} onClick={onMore} size="small">
							再加载 {RESULT_PAGE} 人
						</Button>
					) : (
						total > reach && (
							<span className="text-fg-secondary text-xs">
								{`仅显示匹配度最高的 ${reach} 人。添加条件可以缩小范围。`}
							</span>
						)
					)}
				</div>
			)}
		</div>
	) : null;

	return (
		<CheckboxGroup
			allValues={picks.shownIds}
			aria-label="名单"
			onChange={picks.setShown}
			value={picks.shownPicked}
		>
			{content}
			<PickDock
				root={root}
				loading={growing}
				names={claims.map((claim) => claim.label)}
				onAll={onAll}
				picks={picks}
				total={total}
			/>
		</CheckboxGroup>
	);
}
