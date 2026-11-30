import { useBlocker } from "@tanstack/react-router";
import { useState } from "react";
import { OrgPicker } from "#/components/org-picker";
import { Button } from "#/components/ui/button";
import { Form } from "#/components/ui/form";
import { Input } from "#/components/ui/input";
import { Modal, ModalBody, ModalFooter } from "#/components/ui/modal";
import { Segmented } from "#/components/ui/segmented";
import { Text } from "#/components/ui/text";
import { toast } from "#/components/ui/toast";
import type { OrgNode } from "#/lib/org";
import { useOrganizationDirectory } from "#/routes/-lib/organization-directory";
import type { PoolSummary } from "#/server/talent-pools";

type PoolDraft = {
	name: string;
	visibility: "public" | "org";
	org: string;
};

export function PoolSettings({
	selected,
	loadOrgs,
	onSave,
	afterClose,
}: {
	selected?: PoolSummary;
	loadOrgs: () => Promise<OrgNode[]>;
	onSave: (input: {
		id?: string;
		name: string;
		org: string | null;
	}) => Promise<void>;
	afterClose: () => void;
}) {
	const [open, setOpen] = useState(true);
	const [mode, setMode] = useState<"edit" | "new">(selected ? "edit" : "new");
	const [drafts, setDrafts] = useState<Record<"edit" | "new", PoolDraft>>(
		() => ({
			edit: {
				name: selected?.name ?? "",
				visibility: selected?.org_path ? "org" : "public",
				org: selected?.org_path ?? "",
			},
			new: { name: "", visibility: "public", org: "" },
		}),
	);
	const draft = drafts[mode];
	const [saving, setSaving] = useState(false);
	const organizations = useOrganizationDirectory(
		loadOrgs,
		Boolean(selected?.org_path),
	);

	useBlocker({
		disabled: !saving,
		enableBeforeUnload: saving,
		shouldBlockFn: () => saving,
	});

	function editDraft(next: Partial<PoolDraft>) {
		setDrafts((current) => ({
			...current,
			[mode]: { ...current[mode], ...next },
		}));
	}
	function close() {
		setOpen(false);
	}

	async function save() {
		if (saving || (draft.visibility === "org" && !draft.org)) return;
		const name = draft.name.trim();
		if (!name) return void toast.error("请输入人才池名称");
		setSaving(true);
		try {
			await onSave({
				id: mode === "edit" ? selected?.id : undefined,
				name,
				org: draft.visibility === "org" ? draft.org : null,
			});
			toast.success("人才池已保存");
			close();
		} catch (error) {
			toast.error(error instanceof Error ? error.message : "人才池未保存");
		} finally {
			setSaving(false);
		}
	}

	return (
		<Modal
			afterClose={afterClose}
			className="max-w-md"
			closable={!saving}
			onCancel={close}
			open={open}
			title="管理人才池"
		>
			<Form
				className="min-h-0 flex-auto gap-0"
				layout="vertical"
				onFormSubmit={save}
			>
				<ModalBody className="flex flex-col gap-5">
					{selected && (
						<Segmented
							aria-label="管理方式"
							block
							disabled={saving}
							onChange={setMode}
							options={[
								{ value: "edit", label: "调整所选池" },
								{ value: "new", label: "新建人才池" },
							]}
							value={mode}
						/>
					)}
					{mode === "edit" && selected && (
						<Text className="tabular-nums" size="xs" type="tertiary">
							{selected.creator} · 创建于 {selected.created}
						</Text>
					)}
					<Form.Field label="池名" name="name">
						<Input
							disabled={saving}
							maxLength={100}
							name="name"
							onChange={(event) => editDraft({ name: event.target.value })}
							placeholder="例如：算法储备池"
							required
							value={draft.name}
						/>
					</Form.Field>
					<Form.Field
						desc="默认对所有已开通人才池的账号可见；按部门授权时，仅该部门及持有上级范围的账号可见"
						label="可见范围"
					>
						<Segmented
							aria-label="可见范围"
							block
							disabled={saving}
							onChange={(visibility) => {
								if (visibility === "org") organizations.request();
								editDraft({ visibility });
							}}
							options={[
								{ value: "public", label: "所有已开通人才池的账号" },
								{ value: "org", label: "按部门授权" },
							]}
							value={draft.visibility}
						/>
					</Form.Field>
					{draft.visibility === "org" && (
						<Form.Field label="所属部门">
							<OrgPicker
								disabled={saving}
								{...organizations.picker}
								onChange={(paths) => editDraft({ org: paths[0] ?? "" })}
								single
								value={draft.org ? [draft.org] : []}
							/>
						</Form.Field>
					)}
				</ModalBody>
				<ModalFooter bordered>
					<Button disabled={saving} onClick={close}>
						取消
					</Button>
					<Button
						disabled={draft.visibility === "org" && !draft.org}
						htmlType="submit"
						loading={saving}
						type="primary"
					>
						保存人才池
					</Button>
				</ModalFooter>
			</Form>
		</Modal>
	);
}
