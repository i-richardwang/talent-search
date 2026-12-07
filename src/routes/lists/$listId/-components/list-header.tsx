import { Link, useNavigate, useRouter } from "@tanstack/react-router";
import { DownloadIcon } from "lucide-react";
import { useState } from "react";
import {
	applyList,
	applyListOrThrow,
	ListEditor,
} from "#/components/sourcing-list-actions";
import { ActionIcon } from "#/components/ui/action-icon";
import { Breadcrumb } from "#/components/ui/breadcrumb";
import type { DropdownItem } from "#/components/ui/dropdown-menu";
import { EditableText } from "#/components/ui/editable-text";
import { confirmModal } from "#/components/ui/modal";
import { Tag } from "#/components/ui/tag";
import { toast } from "#/components/ui/toast";
import { useViewerPermissions } from "#/components/viewer-permissions";
import { LIST_STATUS_LABEL } from "#/lib/sourcing-list";
import { PageHeader, PageHeaderMenu } from "#/routes/-components/page-header";
import type { ListBoard } from "../-lib/list-board";

export function ListHeader({
	list,
	onExport,
}: {
	list: ListBoard["list"];
	onExport?: () => Promise<void>;
}) {
	const { abilities } = useViewerPermissions();
	const router = useRouter();
	const navigate = useNavigate();
	const [editing, setEditing] = useState(false);
	const archived = list.status === "archived";

	async function rename(name: string) {
		await applyListOrThrow({
			action: "edit",
			brief: list.brief,
			list: list.id,
			name,
			root: list.root,
		});
		await router.invalidate();
	}

	async function toggleStatus() {
		const status = archived ? "active" : "archived";
		if (await applyList({ action: "status", list: list.id, status })) {
			toast.success(status === "archived" ? "已归档清单" : "已恢复清单");
			await router.invalidate();
		}
	}

	function remove() {
		confirmModal({
			content: `「${list.name}」和每个人在里面的阶段、备注都会删掉，删了不能恢复。人才档案不受影响。`,
			okText: "删除",
			onOk: async () => {
				if (await applyList({ action: "delete", list: list.id })) {
					toast.success("已删除清单");
					await navigate({ to: "/lists" });
					await router.invalidate();
				}
			},
			title: "删除这份清单？",
		});
	}

	const ownerItems: DropdownItem[] = list.isOwner
		? [
				{ key: "edit", label: "清单设置", onClick: () => setEditing(true) },
				{
					key: "status",
					label: archived ? "恢复清单" : "归档清单",
					onClick: () => void toggleStatus(),
				},
				{ type: "divider" },
				{ danger: true, key: "delete", label: "删除清单", onClick: remove },
			]
		: [];

	return (
		<>
			<PageHeader
				leadingAction={
					<Breadcrumb
						items={[
							{
								key: "lists",
								label: "寻访清单",
								render: (
									<Link
										search={archived ? { status: "archived" } : {}}
										to="/lists"
									/>
								),
							},
							{
								key: "list",
								label: (
									<span className="flex min-w-0 items-center gap-2">
										{list.isOwner ? (
											<EditableText
												aria-label="清单名称"
												maxLength={80}
												onChangeEnd={rename}
												required
												value={list.name}
											/>
										) : (
											<span className="truncate">{list.name}</span>
										)}
										{list.visibility === "org" && (
											<Tag size="small">组织共享</Tag>
										)}
										{archived && (
											<Tag size="small">{LIST_STATUS_LABEL.archived}</Tag>
										)}
									</span>
								),
							},
						]}
					/>
				}
				right={
					<>
						{abilities["export:run"] && (
							<ActionIcon
								disabled={!onExport}
								icon={DownloadIcon}
								onClick={onExport}
								size="header"
								title="导出 Excel"
							/>
						)}
						{ownerItems.length > 0 && <PageHeaderMenu items={ownerItems} />}
					</>
				}
				title={null}
			/>
			{list.isOwner && (
				<ListEditor
					done={async () => {
						await router.invalidate();
					}}
					list={list}
					onOpenChange={setEditing}
					open={editing}
				/>
			)}
		</>
	);
}
