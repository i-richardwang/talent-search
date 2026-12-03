import { useRouter } from "@tanstack/react-router";
import { TriangleAlertIcon, UserRoundIcon } from "lucide-react";
import { useState } from "react";
import type { OwnerMutation } from "#/lib/talent-pool";
import { cn } from "#/lib/utils";
import type { PersonOwnerSummary, ResultPerson } from "#/search/result";
import { loadOwnerCandidates, setPersonOwner } from "#/server/talent-functions";
import { AssigneeChoices } from "./assignee-choices";
import { usePoolPermissions } from "./pool-permissions";
import { Button } from "./ui/button";
import { Icon } from "./ui/icon";
import { confirmModal } from "./ui/modal";
import { Popover } from "./ui/popover";
import { Tag } from "./ui/tag";
import { Text } from "./ui/text";
import { toast } from "./ui/toast";

export function OwnerBadge({
	member,
	viewerId,
	compact = false,
}: {
	member: Pick<
		ResultPerson,
		"talentType" | "ownerName" | "ownerId" | "ownerProtected"
	>;
	viewerId: string | null;
	compact?: boolean;
}) {
	if (member.talentType !== "外部候选人") {
		return compact ? null : <span className="text-fg-tertiary">—</span>;
	}
	if (!member.ownerId) {
		return compact ? null : (
			<Text size="xs" type="tertiary">
				未分配
			</Text>
		);
	}
	const isMine = member.ownerId === viewerId;
	if (compact) {
		return (
			<span
				className={cn(
					"inline-flex items-center gap-1 text-xs",
					isMine
						? "text-info"
						: member.ownerProtected
							? "text-warning"
							: "text-fg-secondary",
				)}
			>
				<Icon icon={UserRoundIcon} size={11} />
				<span className="truncate">
					{isMine ? "由我跟进" : `由 ${member.ownerName} 跟进`}
				</span>
			</span>
		);
	}
	return isMine ? (
		<Tag color="info" size="small" variant="filled">
			我负责
		</Tag>
	) : (
		<Tag
			color={member.ownerProtected ? "warning" : undefined}
			size="small"
			title={member.ownerProtected ? "近期活跃保护期内" : "已过保护期"}
			variant="filled"
		>
			{member.ownerName}
		</Tag>
	);
}

export type OwnerNoticeTarget = Pick<
	PersonOwnerSummary,
	"id" | "name" | "activeProtection"
>;

/**
 * 登记联系与快捷改状态共用的防撞单提示条：活跃保护期亮警示，已过保护期中性提醒。
 * 给了 `action` 时写明这次操作不改跟进人；登记联系自己在提示条下给接管的选择，不传。
 */
export function OwnerNotice({
	owner,
	viewerId,
	action,
}: {
	owner?: OwnerNoticeTarget | null;
	viewerId?: string | null;
	action?: string;
}) {
	if (!owner?.id || owner.id === viewerId) return null;
	const active = owner.activeProtection;
	const state = active
		? `当前由 ${owner.name} 近期跟进中`
		: `当前归属 ${owner.name}（已过保护期）`;
	return (
		<div
			className={
				active
					? "flex w-full items-start gap-1.5 rounded-sm bg-warning-fill-tertiary px-2.5 py-1.5 text-warning text-xs"
					: "flex w-full items-start gap-1.5 rounded-sm bg-fill-tertiary px-2.5 py-1.5 text-fg-secondary text-xs"
			}
			role="note"
		>
			<Icon
				className="mt-0.5 shrink-0"
				icon={active ? TriangleAlertIcon : UserRoundIcon}
				size={13}
			/>
			<span>
				{action
					? `${state}，${action}不会自动变更跟进人`
					: active
						? `${state}，请先与对方沟通，避免重复触达`
						: state}
			</span>
		</div>
	);
}

/** 外部候选人的跟进归属条：区分无人负责、本人负责与同事跟进防撞单，支持认领、转交与释放。 */
export function PersonOwner({
	personId,
	owner,
	viewerId,
}: {
	personId: string;
	owner: PersonOwnerSummary;
	viewerId?: string | null;
}) {
	const router = useRouter();
	const permissions = usePoolPermissions();
	const currentViewerId =
		viewerId !== undefined ? viewerId : (permissions.viewerId ?? null);
	const [busy, setBusy] = useState(false);
	const [transferOpen, setTransferOpen] = useState(false);
	const hasOwner = Boolean(owner.id);
	const isMine = Boolean(
		owner.id && currentViewerId && owner.id === currentViewerId,
	);
	const isOther = Boolean(owner.id && !isMine);

	async function runMutation(
		input: OwnerMutation,
		successMessage: string,
	): Promise<boolean> {
		setBusy(true);
		try {
			await setPersonOwner({ data: input });
			toast.success(successMessage);
			await router.invalidate();
			return true;
		} catch (error) {
			toast.error(error instanceof Error ? error.message : "跟进归属更新失败");
			return false;
		} finally {
			setBusy(false);
		}
	}

	function handleClaim() {
		if (owner.claim === "confirm") {
			confirmModal({
				title: `接管「${owner.name}」的跟进归属？`,
				content:
					"该候选人正处于近期跟进保护期内，接管后将由你负责跟进，请确认已与原跟进同事沟通，避免重复触达。",
				okText: "确认接管",
				onOk: async () => {
					await runMutation(
						{ action: "claim", personId, confirmTakeover: true },
						"已接管跟进归属",
					);
				},
			});
			return;
		}
		void runMutation(
			{ action: "claim", personId },
			isOther ? "已接管跟进归属" : "已认领跟进",
		);
	}

	function handleRelease() {
		confirmModal({
			title: "释放跟进归属？",
			content: "释放后其他同事可认领跟进该候选人，历史联系记录不受影响。",
			okText: "释放",
			onOk: async () => {
				await runMutation({ action: "release", personId }, "已释放跟进归属");
			},
		});
	}

	const transferTrigger = owner.canTransfer && (
		<Popover
			className="w-60 p-3"
			content={
				<fieldset
					className="m-0 flex flex-col gap-2 border-0 p-0"
					onClick={(e) => e.stopPropagation()}
					onKeyDown={(e) => e.stopPropagation()}
				>
					<Text size="xs" type="secondary" weight="medium">
						{hasOwner ? "转交跟进给" : "分配跟进给"}
					</Text>
					{transferOpen && (
						<AssigneeChoices
							key={personId}
							load={() => loadOwnerCandidates({ data: { personId } })}
							exclude={owner.id}
							disabled={busy}
							onSelect={async (candidate) => {
								if (
									await runMutation(
										{ action: "transfer", personId, toUserId: candidate.id },
										`已转交给 ${candidate.name} 跟进`,
									)
								)
									setTransferOpen(false);
							}}
						/>
					)}
				</fieldset>
			}
			trigger="click"
			onOpenChange={setTransferOpen}
			open={transferOpen}
			placement="bottomLeft"
		>
			<Button disabled={busy} size="small" type="text">
				{hasOwner ? "转交" : "分配"}
			</Button>
		</Popover>
	);

	return (
		<div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 border-border-secondary border-t pt-2 text-xs">
			<div className="flex min-w-0 flex-wrap items-center gap-1.5">
				{!hasOwner ? (
					<>
						<Icon
							className="shrink-0 text-fg-tertiary"
							icon={UserRoundIcon}
							size={13}
						/>
						<span className="text-fg-secondary">未分配跟进人</span>
					</>
				) : isMine ? (
					<Tag color="info" size="small" variant="filled">
						由我跟进
					</Tag>
				) : owner.activeProtection ? (
					<>
						<Tag color="warning" size="small" variant="filled">
							<Icon icon={TriangleAlertIcon} size={12} />
							<span>由 {owner.name} 跟进</span>
						</Tag>
						<span className="text-fg-secondary">近期活跃，避免重复触达</span>
					</>
				) : (
					<>
						<Tag size="small" variant="filled">
							<Icon icon={UserRoundIcon} size={12} />
							<span>由 {owner.name} 跟进</span>
						</Tag>
						<span className="text-fg-tertiary">已过保护期</span>
					</>
				)}
			</div>
			{(owner.claim || owner.canTransfer || owner.canRelease) && (
				<div className="flex shrink-0 items-center gap-1">
					{owner.claim && (
						<Button
							disabled={busy}
							onClick={handleClaim}
							size="small"
							type="text"
						>
							{isOther ? "接管" : "认领跟进"}
						</Button>
					)}
					{transferTrigger}
					{owner.canRelease && (
						<Button
							disabled={busy}
							onClick={handleRelease}
							size="small"
							type="text"
						>
							释放
						</Button>
					)}
				</div>
			)}
		</div>
	);
}
