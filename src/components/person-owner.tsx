import { useRouter } from "@tanstack/react-router";
import { SearchIcon, TriangleAlertIcon, UserRoundIcon } from "lucide-react";
import { useState } from "react";
import type { OwnerMutation } from "#/lib/talent-pool";
import type { PersonOwnerSummary } from "#/search/result";
import { loadOwnerCandidates, setPersonOwner } from "#/server/talent-functions";
import { usePoolPermissions } from "./pool-permissions";
import { Button } from "./ui/button";
import { Icon } from "./ui/icon";
import { Input } from "./ui/input";
import { confirmModal } from "./ui/modal";
import { Popover } from "./ui/popover";
import { ScrollArea } from "./ui/scroll-area";
import { Tag } from "./ui/tag";
import { Text } from "./ui/text";
import { toast } from "./ui/toast";

type OwnerCandidate = { id: string; name: string };
export type OwnerNoticeTarget = Pick<PersonOwnerSummary, "id" | "name"> & {
	activeProtection?: boolean;
};

/** 候选人当前是否由其他同事跟进（防撞单核心判断）。 */
export function isOwnedByOther(
	owner: OwnerNoticeTarget | null | undefined,
	viewerId: string | null | undefined,
): owner is { id: string; name: string; activeProtection?: boolean } {
	return Boolean(owner?.id && (!viewerId || owner.id !== viewerId));
}

/** 登记联系与快捷改状态共用的防撞单提示条：活跃保护期亮警示，已过保护期中性提醒。 */
export function OwnerNotice({
	owner,
	viewerId,
	action,
}: {
	owner?: OwnerNoticeTarget | null;
	viewerId?: string | null;
	action: string;
}) {
	if (!isOwnedByOther(owner, viewerId)) return null;
	const active = owner.activeProtection !== false;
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
				{active
					? `当前由 ${owner.name} 近期跟进中，${action}不会自动变更跟进人`
					: `当前归属 ${owner.name}（已过保护期），${action}不会自动变更跟进人`}
			</span>
		</div>
	);
}

/** 外部候选人的跟进归属条：区分无人负责、本人负责与同事跟进防撞单，支持认领、转交与释放。 */
export function PersonOwner({
	personId,
	owner,
	viewerId,
	onChanged,
	fetchCandidates,
	mutateOwner,
}: {
	personId: string;
	owner: PersonOwnerSummary;
	viewerId?: string | null;
	onChanged?: () => Promise<void> | void;
	fetchCandidates?: (personId: string) => Promise<OwnerCandidate[]>;
	mutateOwner?: (input: OwnerMutation) => Promise<unknown>;
}) {
	const router = useRouter({ warn: false });
	const permissions = usePoolPermissions();
	const currentViewerId =
		viewerId !== undefined ? viewerId : (permissions.viewerId ?? null);
	const [busy, setBusy] = useState(false);
	const [transferOpen, setTransferOpen] = useState(false);
	const [candidates, setCandidates] = useState<OwnerCandidate[] | null>(null);
	const [loadingCandidates, setLoadingCandidates] = useState(false);
	const [query, setQuery] = useState("");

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
			if (mutateOwner) await mutateOwner(input);
			else await setPersonOwner({ data: input });
			toast.success(successMessage);
			if (onChanged) await onChanged();
			else await router?.invalidate();
			return true;
		} catch (error) {
			toast.error(error instanceof Error ? error.message : "跟进归属更新失败");
			return false;
		} finally {
			setBusy(false);
		}
	}

	async function openTransfer(next: boolean) {
		setTransferOpen(next);
		if (!next) {
			setQuery("");
			return;
		}
		setLoadingCandidates(true);
		try {
			const list = fetchCandidates
				? await fetchCandidates(personId)
				: await loadOwnerCandidates({ data: { personId } });
			setCandidates(list);
		} catch (error) {
			toast.error(
				error instanceof Error ? error.message : "未能加载可转交的同事列表",
			);
			setTransferOpen(false);
		} finally {
			setLoadingCandidates(false);
		}
	}

	function handleClaim() {
		if (isOther && owner.activeProtection) {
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

	const selectable = (candidates ?? []).filter(
		(candidate) =>
			candidate.id !== owner.id &&
			candidate.name.toLowerCase().includes(query.trim().toLowerCase()),
	);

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
					<Input
						aria-label="筛选同事"
						onChange={(e) => setQuery(e.target.value)}
						placeholder="搜索同事姓名"
						prefix={
							<Icon className="text-fg-tertiary" icon={SearchIcon} size={13} />
						}
						size="small"
						value={query}
					/>
					<ScrollArea className="max-h-44" scrollFade>
						{loadingCandidates ? (
							<Text className="block px-1 py-2" size="xs" type="tertiary">
								正在载入同事列表…
							</Text>
						) : selectable.length > 0 ? (
							<div className="flex flex-col gap-0.5">
								{selectable.map((candidate) => (
									<button
										className="focus-ring flex w-full cursor-pointer items-center justify-between rounded-sm border-0 bg-transparent px-2 py-1.5 text-start text-fg text-xs transition-colors hover:bg-fill-tertiary disabled:cursor-not-allowed disabled:opacity-50"
										disabled={busy}
										key={candidate.id}
										onClick={async () => {
											const ok = await runMutation(
												{
													action: "transfer",
													personId,
													toUserId: candidate.id,
												},
												`已转交给 ${candidate.name} 跟进`,
											);
											if (ok) setTransferOpen(false);
										}}
										type="button"
									>
										<span className="truncate">{candidate.name}</span>
									</button>
								))}
							</div>
						) : (
							<Text className="block px-1 py-2" size="xs" type="tertiary">
								{candidates?.length ? "没有匹配的同事" : "暂无可转交的同事"}
							</Text>
						)}
					</ScrollArea>
				</fieldset>
			}
			onOpenChange={(next) => void openTransfer(next)}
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
			{(owner.canClaim || owner.canTransfer || owner.canRelease) && (
				<div className="flex shrink-0 items-center gap-1">
					{owner.canClaim && (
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
