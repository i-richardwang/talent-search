import {
	CheckIcon,
	Clock3Icon,
	PanelRightCloseIcon,
	PlusIcon,
	Trash2Icon,
} from "lucide-react";
import { useEffect, useState } from "react";
import { ActionIcon } from "#/components/ui/action-icon";
import { NavHeader } from "#/components/ui/app-layout";
import { Icon } from "#/components/ui/icon";
import { Popover } from "#/components/ui/popover";
import { Text } from "#/components/ui/text";
import type { CopilotSessionSummary } from "#/kernel/workspace-ops";
import { listCopilotSessions } from "#/surfaces/rpc/workspace-functions";
import { ago } from "../-lib/recent";

export function CopilotToolbar({
	session,
	busy,
	revision,
	onSelect,
	onRemove,
	onClose,
}: {
	session: CopilotSessionSummary | null;
	busy: boolean;
	revision: number;
	onSelect: (id: string | null) => void;
	onRemove: (id: string) => Promise<void>;
	onClose: () => void;
}) {
	const [open, setOpen] = useState(false);
	const [items, setItems] = useState<CopilotSessionSummary[]>([]);
	const [status, setStatus] = useState("");
	const [confirm, setConfirm] = useState<string | null>(null);
	// biome-ignore lint/correctness/useExhaustiveDependencies: 跨标签页刷新通知也要重读列表
	useEffect(() => {
		if (!open) return;
		const request = new AbortController();
		setStatus("正在加载…");
		listCopilotSessions({ signal: request.signal })
			.then((rows) => {
				if (request.signal.aborted) return;
				setItems(rows);
				setStatus(rows.length ? "" : "暂无历史对话");
			})
			.catch(() => {
				if (!request.signal.aborted) setStatus("没能加载对话，请稍后重试");
			});
		return () => request.abort();
	}, [open, revision]);
	const title = session?.title || "新对话";
	return (
		<NavHeader
			left={
				<span
					className="truncate ps-2 font-medium text-fg-secondary"
					title={title}
				>
					{title}
				</span>
			}
			right={
				<>
					<ActionIcon
						size="header"
						title="新对话"
						icon={PlusIcon}
						disabled={busy}
						onClick={() => onSelect(null)}
					/>
					<Popover
						open={open && !busy}
						onOpenChange={(next) => {
							setOpen(next);
							setConfirm(null);
						}}
						trigger="click"
						placement="bottomRight"
						width={288}
						content={
							<div className="flex max-h-[50vh] flex-col gap-1 overflow-y-auto">
								{status ? (
									<Text type="secondary" size="sm">
										{status}
									</Text>
								) : (
									items.map((item) => (
										<div
											key={item.id}
											className="group/reveal flex items-center rounded-md px-1 hover:bg-fill-tertiary"
										>
											<button
												type="button"
												className="flex min-w-0 flex-1 items-center gap-2 rounded-md px-1 py-2 text-start focus-ring"
												onClick={() => {
													setOpen(false);
													onSelect(item.id);
												}}
											>
												<div className="flex min-w-0 flex-1 flex-col">
													<span className="truncate">
														{item.title || "新对话"}
													</span>
													<Text type="tertiary" size="xs">
														{ago({
															ageSeconds:
																(Date.now() - Date.parse(item.updatedAt)) /
																1000,
															at: item.updatedAt,
														})}
													</Text>
												</div>
												{item.id === session?.id && (
													<Icon icon={CheckIcon} size="small" />
												)}
											</button>
											{confirm === item.id ? (
												<button
													type="button"
													className="rounded-md px-2 py-1 text-error text-sm hover:bg-fill-secondary"
													onClick={() => {
														setConfirm(null);
														void onRemove(item.id);
													}}
												>
													确认删除
												</button>
											) : (
												<ActionIcon
													className="reveal"
													title="删除对话"
													size="small"
													icon={Trash2Icon}
													onClick={() => setConfirm(item.id)}
												/>
											)}
										</div>
									))
								)}
							</div>
						}
					>
						<ActionIcon
							size="header"
							title="历史对话"
							icon={Clock3Icon}
							disabled={busy}
						/>
					</Popover>
					<ActionIcon
						size="header"
						title="收起 AI 助手"
						icon={PanelRightCloseIcon}
						tooltipProps={{ hotkey: "mod+j" }}
						onClick={onClose}
					/>
				</>
			}
		/>
	);
}
