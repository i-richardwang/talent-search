import { UserRoundIcon } from "lucide-react";
import { useState } from "react";
import { AssigneeChoices } from "./assignee-choices";
import { Button } from "./ui/button";
import { Divider } from "./ui/divider";
import { Popover } from "./ui/popover";
import { Text } from "./ui/text";
import { toast } from "./ui/toast";
import { ToolbarButton } from "./ui/toolbar";

type Colleague = { id: string; name: string };

/**
 * 勾选外部候选人后的批量分配：认领、分配给同事或释放。服务端跳过他人保护期内的归属和
 * 目标同事看不到的人，结果按更新与跳过的人数提示。
 */
export function BulkAssign({
	viewerId,
	people,
	loadAssignees,
	assign,
	onAssigned,
}: {
	viewerId: string;
	people: string[];
	loadAssignees: () => Promise<Colleague[]>;
	assign: (
		people: string[],
		toUserId: string | null,
	) => Promise<{ updated: number; skipped: number }>;
	onAssigned: () => void;
}) {
	const [open, setOpen] = useState(false);
	const [busy, setBusy] = useState(false);
	async function run(toUserId: string | null, label: string) {
		setBusy(true);
		try {
			const { updated, skipped } = await assign(people, toUserId);
			setOpen(false);
			onAssigned();
			toast.success(
				`${label}：已更新 ${updated} 人${skipped ? `，跳过 ${skipped} 人` : ""}`,
			);
		} catch (error) {
			toast.error(error instanceof Error ? error.message : "跟进人未更新");
		} finally {
			setBusy(false);
		}
	}
	return (
		<Popover
			className="w-56 p-2.5"
			placement="top"
			trigger="click"
			open={open}
			onOpenChange={setOpen}
			content={
				open && (
					<div className="flex flex-col gap-1.5">
						<Button
							disabled={busy}
							type="text"
							size="small"
							onClick={() => run(viewerId, "认领为我负责")}
						>
							认领为我负责
						</Button>
						<Divider />
						<Text size="xs" type="tertiary">
							分配给同事
						</Text>
						<AssigneeChoices
							load={loadAssignees}
							exclude={viewerId}
							disabled={busy}
							onSelect={(c) => run(c.id, `分配给 ${c.name}`)}
						/>
						<Divider />
						<Button
							disabled={busy}
							type="text"
							size="small"
							onClick={() => run(null, "释放归属")}
						>
							释放归属
						</Button>
					</div>
				)
			}
		>
			<ToolbarButton
				render={
					<Button
						icon={UserRoundIcon}
						loading={busy}
						size="small"
						type="text"
					/>
				}
			>
				分配跟进人
			</ToolbarButton>
		</Popover>
	);
}
