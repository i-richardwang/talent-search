import { Link, useRouter } from "@tanstack/react-router";
import {
	ChevronLeftIcon,
	Maximize2Icon,
	RotateCwIcon,
	XIcon,
} from "lucide-react";
import { type ReactNode, use } from "react";
import type { Evidence } from "#/capabilities/search/result";
import { DetailSection } from "#/components/detail-drawer";
import { PersonActions } from "#/components/person-actions";
import { TIMELINE_RAIL } from "#/components/person-career";
import { type PersonData, PersonDetail } from "#/components/person-detail";
import { PersonTitle } from "#/components/person-summary";
import type { NamedVerification } from "#/components/search-verification";
import { ActionIcon } from "#/components/ui/action-icon";
import {
	ContentDetailContext,
	NavHeaderTitle,
} from "#/components/ui/app-layout";
import { Button } from "#/components/ui/button";
import { Empty } from "#/components/ui/empty";
import { Skeleton } from "#/components/ui/skeleton";
import type { PersonVerification } from "#/kernel/search/verification";
import { countedOf } from "../-lib/claim-lines";
import { PaneHeader } from "./pane-header";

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

const PENDING_STAGES = [0, 1, 2] as const;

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

export function timelineVerification(
	evidence: Evidence[],
	verification?: PersonVerification,
	labels?: ReadonlyMap<string, string>,
) {
	const details: NamedVerification[] = [];
	for (const c of verification?.claims ?? []) {
		if (c.experienceId !== null && c.status !== "pending")
			details.push({ ...c, label: labels?.get(c.conditionId) ?? "经历要求" });
	}
	for (const e of evidence) {
		if (
			!e.verdict ||
			details.some(
				(c) =>
					c.conditionId === e.conditionId && c.experienceId === e.experienceId,
			)
		)
			continue;
		const claim = verification?.claims.find(
			(c) => c.conditionId === e.conditionId,
		);
		if (claim)
			details.push({
				...claim,
				label: labels?.get(e.conditionId) ?? "经历要求",
				experienceId: e.experienceId,
				status: e.verdict,
				score: e.matchScore,
				quote: e.quote,
				reason: e.reason,
			});
	}
	return details;
}

export function Person({
	data,
	today,
	evidence,
	verification,
	labels,
	turnIds,
}: {
	data: PersonData;
	today: string;
	evidence: Evidence[];
	verification?: PersonVerification;
	labels?: ReadonlyMap<string, string>;
	turnIds: readonly string[];
}) {
	const { person } = data;
	const slot = use(ContentDetailContext);
	const focused = Boolean(slot && !slot.split);
	const backLink = (
		<Link
			from="/s/$turnId/p/$personId"
			params={(prev) => prev}
			replace
			search={(prev) => prev}
			to="/s/$turnId"
		/>
	);
	return (
		/* 按 personId 重置 key 以重播切人淡入动画，并重置内部页签状态 */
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
						{!focused && (
							<ActionIcon
								icon={XIcon}
								render={backLink}
								size="header"
								title="关闭"
								tooltipProps={{ hotkey: "esc" }}
							/>
						)}
					</>
				}
				title={
					<>
						{focused && (
							<ActionIcon
								aria-label="返回名单"
								icon={ChevronLeftIcon}
								render={backLink}
								size="header"
								title="返回名单"
								tooltipProps={{ hotkey: "esc" }}
							/>
						)}
						<NavHeaderTitle as="h2">
							<PersonTitle person={person} />
						</NavHeaderTitle>
					</>
				}
			>
				<PersonDetail
					data={data}
					scene={{
						kind: "search",
						counted: countedOf(evidence),
						verification: timelineVerification(evidence, verification, labels),
						turnIds,
					}}
					today={today}
				/>
			</Pane>
		</div>
	);
}
