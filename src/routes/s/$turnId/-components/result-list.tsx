import { Link } from "@tanstack/react-router";
import { UserRoundIcon } from "lucide-react";
import type { AttemptFault } from "#/capabilities/search/attempt-fault";
import type { QueryCondition } from "#/capabilities/search/query";
import type { SearchOutcome } from "#/capabilities/search/result";
import type { SearchSpec } from "#/capabilities/search/spec";
import type { SearchMode } from "#/capabilities/search/turn-store";
import { RESULT_PAGE } from "#/capabilities/search/weights";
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
import { cn } from "#/kernel/utils";
import { useDelayed } from "../../../-lib/delayed";
import type { ListWait } from "../-lib/nav-phase";
import { type Picks, usePicking } from "../-lib/picks";
import { reachOf, type View } from "../-lib/view-params";
import { ClaimProgress, ClaimRow } from "./claim-evidence";
import { PickDock } from "./pick-dock";
import { ListFailed, NoResults, ResultHeader } from "./result-state";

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
	personId,
	wait,
	canMore,
	growing,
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
	wait: ListWait | null;
	canMore: boolean;
	growing: boolean;
	onMore: () => void;
	spec: SearchSpec;
	mode: SearchMode;
	turnId: string;
	root?: string;
	onChange: (next: Partial<View>) => void;
	onReviseQuery: (next: QueryCondition[]) => unknown;
	onEditQuery?: (example?: string) => void;
	onSay?: (text: string) => unknown;
	onContinue?: () => unknown;
	picks: Picks;
	failure: { fault: AttemptFault; onRetry: () => unknown } | null;
}) {
	const { results, claims, order, total } = outcome;
	const reach = reachOf(total);
	const unsettled =
		wait?.list === "skeleton" ||
		(wait?.list === "keep" && results.length === 0);
	const skeleton = useDelayed(unsettled);
	// 200ms 延迟内保留旧名单；无旧名单时先仅渲染表头，避免空态闪现
	const blank = skeleton || (unsettled && results.length === 0);
	const picking = usePicking();

	const head = (
		<ListViewHeader
			pick={
				picking.enabled ? (
					<Tooltip title={`全选这 ${results.length} 人`}>
						<Checkbox
							aria-label={`全选这 ${results.length} 人`}
							disabled={blank}
							parent
							size={18}
						/>
					</Tooltip>
				) : undefined
			}
		>
			<ResultHeader order={order} total={total} wait={wait} />
		</ListViewHeader>
	);

	const evidenced = claims.length > 0;
	const graded = claims.some((claim) => claim.mode === "boost");
	const { viewerId } = useViewerPermissions();
	const rows = picks.rows.map(({ person: e, lines }) => {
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
				extra={graded && <ClaimProgress lines={lines} name={e.name} />}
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
					<RowSkeleton key={i} picking={picking.enabled} />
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
		// 后台补人期间已有结果仍可交互，不标记 aria-busy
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
