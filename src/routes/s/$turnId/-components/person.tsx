import { Link, useRouter } from "@tanstack/react-router";
import { Maximize2Icon, RotateCwIcon, XIcon } from "lucide-react";
import type { ReactNode } from "react";
import { DetailSection } from "#/components/detail-drawer";
import { PersonActions } from "#/components/person-actions";
import { TIMELINE_RAIL } from "#/components/person-career";
import { type PersonData, PersonDetail } from "#/components/person-detail";
import { PersonTitle } from "#/components/person-summary";
import { ActionIcon } from "#/components/ui/action-icon";
import { NavHeaderTitle } from "#/components/ui/app-layout";
import { Button } from "#/components/ui/button";
import { Empty } from "#/components/ui/empty";
import { Skeleton } from "#/components/ui/skeleton";
import type { Evidence } from "#/search/result";
import { countedOf } from "../-lib/claim-lines";
import { PaneHeader } from "./pane-header";

/* 一个人的详情（`p.$personId.tsx` 的三种内容）：详情、换人途中的骨架、找不到这个工号。 */

/** 详情的外壳：页头吸在顶上，滚到哪都看得见在看谁。骨架和详情共用它，换人时页头不跳。 */
function Pane({
	title,
	right,
	children,
}: {
	title: ReactNode;
	right?: ReactNode;
	children: ReactNode;
}) {
	return (
		<div className="pb-16" data-pane="detail">
			<PaneHeader
				className="sticky top-0 z-stick bg-container"
				right={right}
				title={title}
			/>
			<div className="flex flex-col gap-4 px-4 pt-4">{children}</div>
		</div>
	);
}

/** 骨架里的时间轴画几段：一屏里看得见的段数，够看出是一条时间轴。 */
const PENDING_STAGES = [0, 1, 2] as const;

/**
 * 换人途中的骨架，和详情同一个形状，等过 `p.$personId.tsx` 的
 * `pendingMs` 才画，快的时候上一个人留着，直到下一个人画出来。
 */
export function PersonPending() {
	return (
		<Pane title={<Skeleton.Text className="w-32" />}>
			<div className="flex flex-col gap-1">
				<Skeleton.Text width="48%" />
				<Skeleton.Text size="xs" width="66%" />
			</div>
			<div className="flex items-center gap-4 px-2 py-2">
				<Skeleton.Text size="sm" width={26} />
				<Skeleton.Text size="sm" width={58} />
				<Skeleton.Text size="sm" width={58} />
			</div>
			<DetailSection title="任职经历">
				<div className="mb-4">
					<Skeleton height={10} />
					<div className="mt-1.5 flex h-4 items-center justify-between">
						<Skeleton.Text size="xs" width={28} />
						<Skeleton.Text size="xs" width={28} />
					</div>
				</div>
				<ol className="flex flex-col">
					{PENDING_STAGES.map((stage) => (
						<li className={TIMELINE_RAIL} key={stage}>
							<span className="flex flex-col items-center pt-2">
								<span className="flex h-(--text-base--line-height) items-center">
									<Skeleton.Avatar size={10} />
								</span>
								{stage < PENDING_STAGES.length - 1 && (
									<span className="w-px flex-1 bg-border" />
								)}
							</span>
							<div className={stage < PENDING_STAGES.length - 1 ? "pb-3" : ""}>
								<div className="px-3 py-2">
									<Skeleton.Text width="45%" />
									<Skeleton.Text className="mt-0.5" size="xs" width="65%" />
								</div>
							</div>
						</li>
					))}
				</ol>
			</DetailSection>
		</Pane>
	);
}

/** 和页面不存在、记录不存在同一个组件族，不给插图。名单还在，下一步是关掉这一栏回去。 */
export function PersonNotFound() {
	return (
		<Empty
			action={
				<Button
					render={
						<Link
							from="/s/$turnId/p/$personId"
							params={(prev) => prev}
							replace
							search={(prev) => prev}
							to="/s/$turnId"
						/>
					}
				>
					回到名单
				</Button>
			}
			description="可能已经离职或调出，人才库里没有这个人的记录了。"
			title="找不到这个人"
		/>
	);
}

/** 取这个人的详情时出了错：只换这一栏，名单留着，重新取一次。 */
export function PersonFailed() {
	const router = useRouter();
	return (
		<Empty
			action={
				<Button icon={RotateCwIcon} onClick={() => router.invalidate()}>
					重新加载
				</Button>
			}
			description="可能是网络或服务器的临时问题，重新加载一次试试。"
			title="没能打开这个人的详情"
		/>
	);
}

/**
 * 搜索右栏里的一个人（窄屏是弹窗）：页头是名字和编号，右边登记联系、加入清单、展开到
 * 完整档案和关闭；正文是 `PersonDetail`，履历里标出这次搜索算数的段。
 *
 * `evidence` 是这个人在当前检索里的全部证据；不在名单上、或名单按人排时是空的。
 * 要接着和 AI 说话，关掉详情回到线程。
 */
export function Person({
	data,
	today,
	evidence,
	turnIds,
}: {
	data: PersonData;
	today: string;
	evidence: Evidence[];
	turnIds: readonly string[];
}) {
	const { person } = data;
	return (
		/* 换人时整栏淡入一次；按 personId 换 key 让动画重播，页签也回到「履历」。 */
		<div className="settle" key={person.personId}>
			<Pane
				right={
					<>
						<PersonActions owner={data.owner} person={person} />
						<ActionIcon
							icon={Maximize2Icon}
							render={
								<Link
									params={{ personId: person.personId }}
									to="/p/$personId"
								/>
							}
							size="header"
							title="展开到完整档案"
						/>
						<ActionIcon
							icon={XIcon}
							render={
								<Link
									from="/s/$turnId/p/$personId"
									params={(prev) => prev}
									replace
									search={(prev) => prev}
									to="/s/$turnId"
								/>
							}
							size="header"
							title="关闭"
							tooltipProps={{ hotkey: "esc" }}
						/>
					</>
				}
				title={
					<NavHeaderTitle as="h2">
						<PersonTitle person={person} />
					</NavHeaderTitle>
				}
			>
				<PersonDetail
					data={data}
					scene={{ kind: "search", counted: countedOf(evidence), turnIds }}
					today={today}
				/>
			</Pane>
		</div>
	);
}
