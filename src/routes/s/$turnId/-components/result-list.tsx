import { Link } from "@tanstack/react-router";
import { UserRoundIcon } from "lucide-react";
import { IntentTag } from "#/components/person-status";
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
import { useViewerPermissions } from "#/components/viewer-permissions";
import {
	intentOf,
	ownerLabel,
	roleLine,
	STATUS_FIELD,
} from "#/kernel/person-status";
import type { AttemptFault } from "#/kernel/search/attempt-fault";
import {
	activeConditions,
	type QueryCondition,
	type SearchSpec,
} from "#/kernel/search/query";
import { listingOf, type SearchOutcome } from "#/kernel/search/result";
import { NOTHING_TO_READ } from "#/kernel/search/verification";
import { RESULT_PAGE } from "#/kernel/search/weights";
import { cn } from "#/kernel/utils";
import type { Composer } from "../../../-components/mode-select";
import { useDelayed } from "../../../-lib/delayed";
import type { ListWait } from "../-lib/nav-phase";
import { type Picks, usePicking } from "../-lib/picks";
import type { TurnVerification } from "../-lib/turn-verify";
import { reachOf, type View } from "../-lib/view-params";
import { ClaimExcerpt, ClaimProgress, ClaimRow } from "./claim-evidence";
import { PickDock } from "./pick-dock";
import {
	ListFailed,
	NobodyYet,
	NoResults,
	RefreshNotice,
	ResultHeader,
	VerificationNote,
} from "./result-state";

const SKELETON_ROWS = 6;

function RowSkeleton({ picking }: { picking: boolean }) {
	return (
		<ListViewRow aria-hidden="true" pick={picking ? null : undefined}>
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
	verification,
	personId,
	wait,
	canMore,
	growing,
	onMore,
	onStop,
	spec,
	composer,
	turnId,
	root,
	onChange,
	onReviseQuery,
	onEditQuery,
	onSay,
	picks,
	failure,
}: {
	/** 还没有结果时为 null。 */
	outcome: SearchOutcome | null;
	verification?: TurnVerification;
	personId: string | undefined;
	wait: ListWait | null;
	canMore: boolean;
	growing: boolean;
	onMore: () => void;
	/** 正在理解这句话时可以停下。 */
	onStop?: () => void;
	spec: SearchSpec;
	composer: Composer;
	turnId: string;
	root?: string;
	onChange: (next: Partial<View>) => void;
	onReviseQuery: (next: QueryCondition[]) => unknown;
	onEditQuery: (example?: string) => void;
	onSay?: (text: string) => unknown;
	picks: Picks;
	failure: { fault: AttemptFault; onRetry: () => unknown } | null;
}) {
	const listing = listingOf(outcome);
	const ranked = listing?.order === "evidence" ? listing : null;
	const { unread, remaining, frontierUnread } = ranked ?? NOTHING_TO_READ;
	const claims = ranked?.claims ?? [];
	const total = listing?.total ?? 0;
	const verifiable = ranked?.verifiable ?? false;
	const conditions = activeConditions(spec);
	const labels = verifiable
		? new Map(conditions.map((c) => [c.id, c.label]))
		: undefined;
	const rankingOnly = !conditions.some(
		(c) => c.seek?.criterion && c.mode !== "boost",
	);
	const reach = reachOf(total);
	const unsettled = wait?.list === "skeleton";
	const skeleton = useDelayed(unsettled);
	const count = listing?.results.length ?? 0;
	// 200ms 延迟内保留旧名单；无旧名单时先仅渲染表头，避免空态闪现
	const blank = skeleton || (unsettled && count === 0);
	const picking = usePicking();

	const refreshNotice =
		!wait && verification?.refreshList ? (
			<RefreshNotice
				busy={verification.busy}
				retry={verification.refreshList}
			/>
		) : null;

	const head = (
		<ListViewHeader
			pick={
				picking.enabled ? (
					<Tooltip title={`全选这 ${count} 人`}>
						<Checkbox
							aria-label={`全选这 ${count} 人`}
							disabled={blank || count === 0}
							parent
							size={18}
						/>
					</Tooltip>
				) : undefined
			}
		>
			<div className="flex items-center gap-1">
				<ResultHeader
					listed={listing && { order: listing.order, total }}
					wait={wait}
				/>
				{onStop && (
					<Button onClick={onStop} size="small" type="text-secondary">
						停止
					</Button>
				)}
			</div>
			{refreshNotice ??
				(!wait && verification && (
					<VerificationNote
						unread={unread}
						pendingScores={
							rankingOnly || remaining > frontierUnread ? remaining : 0
						}
						verification={verification}
					/>
				))}
		</ListViewHeader>
	);

	const evidenced = claims.length > 0;
	const graded =
		verifiable ||
		claims.length > 1 ||
		claims.some((claim) => claim.mode === "boost");
	const { viewerId } = useViewerPermissions();
	const rows = picks.rows.map(({ person: e, lines, verification: row }) => {
		const v = verifiable ? row : undefined;
		const current = e.personId === personId;
		const intent = intentOf(e);
		const external = e.talentType === "外部候选人";
		const shown = external
			? { place: e.recentCompany, title: e.recentTitle }
			: undefined;
		const position = roleLine(e);
		const owner =
			intent && e.ownerId && e.ownerId !== viewerId
				? ownerLabel({ id: e.ownerId, name: e.ownerName }, viewerId)
				: null;
		return (
			<ListViewRow
				className={cn("scroll-my-12", wait?.list === "dim" && "opacity-60")}
				current={current}
				data-person-id={e.personId}
				extra={
					graded && (
						<ClaimProgress
							lines={lines}
							name={e.name}
							verification={v}
							labels={labels}
							busy={
								v?.status === "pending" && !refreshNotice && verification?.busy
							}
						/>
					)
				}
				key={e.personId}
				pick={
					picking.enabled ? (
						<Checkbox
							aria-label={`选择 ${e.name}`}
							onClick={(event) => {
								if (picks.pointAt(e.personId, event.shiftKey))
									event.preventBaseUIHandler();
							}}
							onPointerDown={(event) => {
								// 阻止 Shift+点击 触发浏览器跨行文本选中
								if (event.shiftKey) event.preventDefault();
							}}
							size={18}
							value={e.personId}
						/>
					) : undefined
				}
			>
				<div className="flex items-center gap-2">
					<ListViewLink
						aria-current={current ? "page" : undefined}
						className="min-w-0 shrink-0"
						render={
							// 禁用预取：加载详情会写入查看审计日志，悬停不算查看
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
							className="ms-auto inline-flex shrink-0 items-center gap-1 @max-lg:hidden"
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
				{v && <ClaimExcerpt verification={v} />}
			</ListViewRow>
		);
	});

	const reason =
		outcome?.order === "unlisted" ? outcome.reason : listing?.empty;
	const content = failure ? (
		<ListFailed fault={failure.fault} onRetry={failure.onRetry} />
	) : blank ? (
		<ListView aria-busy="true">
			{head}
			{skeleton &&
				Array.from({ length: SKELETON_ROWS }, (_, i) => (
					// biome-ignore lint/suspicious/noArrayIndexKey: 占位行只按位置区分
					<RowSkeleton key={i} picking={picking.enabled} />
				))}
		</ListView>
	) : !count && refreshNotice ? (
		refreshNotice
	) : reason ? (
		<div
			aria-busy={wait ? "true" : undefined}
			className={cn("transition-opacity", wait?.list === "dim" && "opacity-60")}
		>
			<NoResults
				composer={composer}
				onChange={onChange}
				onEditQuery={onEditQuery}
				onReviseQuery={onReviseQuery}
				onSay={onSay}
				reason={reason}
				spec={spec}
			/>
		</div>
	) : count > 0 ? (
		<div aria-busy={wait ? "true" : undefined}>
			<ListView>
				{head}
				{rows}
			</ListView>
			{total > RESULT_PAGE && (
				<div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-2 py-3">
					<span className="text-fg-secondary text-xs">
						已显示 <b className="tabular-nums">{count}</b> 人
					</span>
					{canMore ? (
						<Button loading={growing} onClick={onMore} size="small">
							再加载 {RESULT_PAGE} 人
						</Button>
					) : (
						total > reach && (
							<span className="text-fg-secondary text-xs">
								仅显示匹配度最高的 {reach} 人。添加条件可以缩小范围。
							</span>
						)
					)}
				</div>
			)}
		</div>
	) : verifiable ? (
		<NobodyYet
			unread={unread}
			verification={verification}
			waiting={wait !== null}
		/>
	) : null;

	if (!picking.enabled) return content;
	return (
		<CheckboxGroup
			allValues={picks.shownIds}
			aria-label="名单"
			onChange={picks.setShown}
			value={picks.shownPicked}
		>
			{content}
			<PickDock collect={picking.collect} picks={picks} root={root} />
		</CheckboxGroup>
	);
}
