import { Link } from "@tanstack/react-router";
import { FileUpIcon, FolderOpenIcon, PlusIcon, UsersIcon } from "lucide-react";
import type { ReactNode } from "react";
import { usePoolPermissions } from "#/components/pool-permissions";
import { ActionIcon } from "#/components/ui/action-icon";
import {
	AppNavDrawer,
	AppNavDrawerClose,
	NavHeader,
	NavHeaderTitle,
} from "#/components/ui/app-layout";
import { DraggablePanel } from "#/components/ui/draggable-panel";
import { NavItem, NavSection } from "#/components/ui/nav-item";
import { ScrollArea } from "#/components/ui/scroll-area";
import { Text } from "#/components/ui/text";
import { poolSearch } from "#/routes/-lib/pool-search";
import { useStoredWidth } from "#/routes/-lib/stored";
import type { PoolSummary } from "#/server/talent-pools";
import type { PoolView } from "../-lib/pool-view";

const NAV_BOUNDS = { fallback: 204, max: 280, min: 184 } as const;

/**
 * 人才池这一页的左栏：全部候选人、导入与确认，再按池看。宽屏是一栏能拖宽窄，窄屏同一份
 * 内容从左边滑出（`drawer`）。
 */
export function PoolNav({
	pools,
	pendingImports,
	view,
	drawer,
	onNewPool,
}: {
	pools: readonly PoolSummary[];
	/** 等着确认的简历有几份，导入与确认那一行写出来。 */
	pendingImports: number;
	view: PoolView;
	drawer: { open: boolean; onClose: () => void };
	/** 新建一个池；不给就是没有这个权限。 */
	onNewPool?: () => void;
}) {
	const [width, setWidth] = useStoredWidth("pool-nav-width", NAV_BOUNDS);
	const content = (close?: ReactNode) => (
		<>
			<NavHeader
				left={<NavHeaderTitle as="h2">人才池</NavHeaderTitle>}
				right={
					<>
						{onNewPool && (
							<ActionIcon
								icon={PlusIcon}
								onClick={() => {
									drawer.onClose();
									onNewPool();
								}}
								size="header"
								title="新建人才池"
							/>
						)}
						{close}
					</>
				}
			/>
			<PoolNavItems
				onPick={drawer.onClose}
				pendingImports={pendingImports}
				pools={pools}
				view={view}
			/>
		</>
	);
	return (
		<>
			<div className="hidden h-full shrink-0 md:flex">
				<DraggablePanel
					aria-label="人才池"
					className="h-full bg-container-secondary"
					classNames={{ content: "overflow-hidden" }}
					defaultSize={NAV_BOUNDS.fallback}
					expand
					maxWidth={NAV_BOUNDS.max}
					minWidth={NAV_BOUNDS.min}
					onSizeChange={setWidth}
					placement="left"
					showHandleWideArea={false}
					size={width}
				>
					{content()}
				</DraggablePanel>
			</div>
			<AppNavDrawer label="人才池" onClose={drawer.onClose} open={drawer.open}>
				{content(<AppNavDrawerClose onClose={drawer.onClose} />)}
			</AppNavDrawer>
		</>
	);
}

function PoolNavItems({
	pools,
	pendingImports,
	view,
	onPick,
}: {
	pools: readonly PoolSummary[];
	pendingImports: number;
	view: PoolView;
	onPick: () => void;
}) {
	const { operate } = usePoolPermissions();
	const imports = view.tab === "imports";
	return (
		<ScrollArea
			className="min-h-0 flex-1"
			contentClassName="flex flex-col gap-0.5 px-2 pb-2"
			scrollFade
		>
			<NavItem
				active={!imports && !view.pool}
				icon={UsersIcon}
				onClick={onPick}
				render={<Link search={poolSearch({})} to="/pools" />}
			>
				全部候选人
			</NavItem>
			{operate && (
				<NavItem
					active={imports}
					extra={
						pendingImports > 0 ? (
							<Text size="xs" type="secondary">
								{pendingImports}
							</Text>
						) : undefined
					}
					icon={FileUpIcon}
					onClick={onPick}
					render={<Link search={poolSearch({ tab: "imports" })} to="/pools" />}
				>
					导入与确认
				</NavItem>
			)}
			{pools.length > 0 && (
				<NavSection title="按池查看">
					{pools.map((p) => (
						<NavItem
							active={view.pool?.id === p.id}
							icon={FolderOpenIcon}
							key={p.id}
							onClick={onPick}
							render={
								<Link search={poolSearch({ poolId: p.id })} to="/pools" />
							}
						>
							{p.name}
						</NavItem>
					))}
				</NavSection>
			)}
		</ScrollArea>
	);
}
