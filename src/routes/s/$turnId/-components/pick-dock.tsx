import {
	DownloadIcon,
	FolderInputIcon,
	ListIcon,
	ListPlusIcon,
	XIcon,
} from "lucide-react";
import { useState } from "react";
import { AddToPool } from "#/components/add-to-pool";
import { CollectToList } from "#/components/sourcing-list-actions";
import { ActionIcon } from "#/components/ui/action-icon";
import { Alert } from "#/components/ui/alert";
import { Button } from "#/components/ui/button";
import { Checkbox } from "#/components/ui/checkbox";
import { Form } from "#/components/ui/form";
import { List, ListItem } from "#/components/ui/list";
import { Modal, ModalBody, ModalFooter } from "#/components/ui/modal";
import { Popover } from "#/components/ui/popover";
import { Tag } from "#/components/ui/tag";
import { Text } from "#/components/ui/text";
import { toast } from "#/components/ui/toast";
import { Toolbar, ToolbarButton } from "#/components/ui/toolbar";
import { useViewerPermissions } from "#/components/viewer-permissions";
import { downloadRoster, exportColumns } from "#/lib/export";
import { logExport } from "#/server/functions";
import type { Pick, Picks } from "../-lib/picks";
import { reachOf } from "../-lib/view-params";

export function PickDock({
	picks,
	root,
	names,
	total,
	onAll,
	loading,
}: {
	root?: string;
	picks: Picks;
	names: string[];
	total: number;
	onAll: () => void;
	loading: boolean;
}) {
	const { clear, picked, remove, shownIds } = picks;
	// 按检索名次排序而非点选顺序，确保已选清单与导出表格顺序一致
	const chosen = [...picked.values()].sort((a, b) => a.rank - b.rank);
	const { abilities } = useViewerPermissions();
	const external = chosen.filter((p) => p.talentType === "外部候选人");
	if (chosen.length === 0) return null;

	return (
		<Toolbar
			aria-label="已选择的人"
			clearHotkey="esc"
			count={chosen.length}
			onClear={clear}
		>
			<Chosen chosen={chosen} onList={new Set(shownIds)} onRemove={remove} />
			<CollectToList
				people={chosen.map((p) => p.personId)}
				root={root}
				trigger={(open, opening) => (
					<ToolbarButton
						onClick={open}
						render={
							<Button
								icon={ListPlusIcon}
								loading={opening}
								size="small"
								type="text"
							/>
						}
					>
						加入清单
					</ToolbarButton>
				)}
			/>
			{abilities["pool:operate"] && external.length > 0 && (
				<AddToPool
					people={external.map((p) => p.personId)}
					internal={chosen.length - external.length}
					trigger={(open, opening) => (
						<ToolbarButton
							onClick={open}
							render={
								<Button
									icon={FolderInputIcon}
									loading={opening}
									size="small"
									type="text"
								/>
							}
						>
							加入人才池
						</ToolbarButton>
					)}
				/>
			)}
			{abilities["export:run"] && (
				<ExportDialog
					loading={loading}
					names={names}
					onAll={onAll}
					picked={chosen}
					reach={reachOf(total)}
					total={total}
				/>
			)}
		</Toolbar>
	);
}

function Chosen({
	chosen,
	onList,
	onRemove,
}: {
	chosen: Pick[];
	onList: ReadonlySet<string>;
	onRemove: (personId: string) => void;
}) {
	return (
		<Popover
			width={256}
			content={
				<>
					<Text as="div" className="px-1" weight="medium">
						已选的人
					</Text>
					<List className="-mx-1">
						{chosen.map((one) => (
							<ListItem
								actions={
									<ActionIcon
										aria-label={`移除 ${one.name}`}
										icon={XIcon}
										onClick={() => onRemove(one.personId)}
										size="small"
									/>
								}
								description={
									onList.has(one.personId) ? undefined : "不在名单上"
								}
								key={one.personId}
								title={one.name}
							/>
						))}
					</List>
				</>
			}
			nativeButton
			placement="top"
			popupProps={{ "aria-label": "已选的人" }}
			trigger="click"
		>
			<ToolbarButton
				render={<ActionIcon icon={ListIcon} size="small" title="已选的人" />}
			/>
		</Popover>
	);
}

function ExportDialog({
	picked,
	names,
	total,
	reach,
	onAll,
	loading,
}: {
	picked: Pick[];
	names: string[];
	total: number;
	reach: number;
	onAll: () => void;
	loading: boolean;
}) {
	const [open, setOpen] = useState(false);
	const [evidence, setEvidence] = useState(true);
	const on = evidence && names.length > 0;

	const [exporting, setExporting] = useState(false);
	const close = () => setOpen(false);

	async function exportList() {
		setExporting(true);
		try {
			// 先写审计日志再生成文件，审计失败则中止导出
			await logExport({
				data: picked.map(({ personId, accessKey }) => ({
					personId,
					accessKey,
				})),
			});
			await downloadRoster(picked, names, on);
			close();
			toast.success(`已导出 ${picked.length} 人的名单`);
		} catch {
			toast.error("没能导出名单，请重试。");
		} finally {
			setExporting(false);
		}
	}

	return (
		<>
			<ToolbarButton
				onClick={() => setOpen(true)}
				render={
					<ActionIcon
						icon={DownloadIcon}
						size="small"
						title={`导出 ${picked.length} 人`}
					/>
				}
			/>
			<Modal
				width={420}
				closable={!exporting}
				onCancel={close}
				open={open}
				title={`导出这 ${picked.length} 人`}
			>
				<ModalBody className="flex flex-col gap-4">
					<p className="text-fg-secondary">
						一份 Excel 表格，保留完整工号和匹配证据。
					</p>
					<div className="flex flex-wrap gap-1.5">
						{exportColumns(picked).map((col) => (
							<Tag key={col} variant="outlined">
								{col}
							</Tag>
						))}
						{/* 主张允许同名，key 使用位置索引 */}
						{on && names.map((name, i) => <Tag key={String(i)}>{name}</Tag>)}
					</div>
					<Form>
						<Form.Field
							desc="勾上之后，导出的表里会多出这次查询的每一条条件。"
							label="每条条件一列，写上匹配证据"
						>
							<Checkbox
								checked={evidence}
								disabled={exporting || names.length === 0}
								onChange={setEvidence}
							/>
						</Form.Field>
					</Form>
					{picked.length < reach && (
						<Alert
							action={
								<Button
									disabled={exporting}
									loading={loading}
									onClick={onAll}
									size="small"
								>
									选择全部 {reach} 人
								</Button>
							}
							title={
								<>
									这份表是你选择的 {picked.length} 人。符合条件的共 {total} 人
									{total > reach && `，仅显示匹配度最高的 ${reach} 人`}。
								</>
							}
							type="info"
						/>
					)}
				</ModalBody>
				<ModalFooter>
					<Button disabled={exporting} onClick={close}>
						取消
					</Button>
					<Button
						icon={DownloadIcon}
						loading={exporting}
						onClick={exportList}
						type="primary"
					>
						下载
					</Button>
				</ModalFooter>
			</Modal>
		</>
	);
}
