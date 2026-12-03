import { useBlocker } from "@tanstack/react-router";
import { useState } from "react";
import { OrgPicker, useOrganizationDirectory } from "#/components/org-picker";
import { Button } from "#/components/ui/button";
import { Form } from "#/components/ui/form";
import { Input } from "#/components/ui/input";
import { Modal, ModalBody, ModalFooter } from "#/components/ui/modal";
import { Radio, RadioGroup } from "#/components/ui/radio";
import { toast } from "#/components/ui/toast";
import type { OrgNode } from "#/lib/org";
import type { PoolSummary } from "#/server/talent-pools";

type PoolDraft = {
	name: string;
	visibility: "public" | "org";
	org: string;
};

/**
 * 一个池的设置：池名和谁看得到。不给 `selected` 就是新建一个池。
 */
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
	const [draft, setDraft] = useState<PoolDraft>(() => ({
		name: selected?.name ?? "",
		visibility: selected?.org_path ? "org" : "public",
		org: selected?.org_path ?? "",
	}));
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
		setDraft((current) => ({ ...current, ...next }));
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
				id: selected?.id,
				name,
				org: draft.visibility === "org" ? draft.org : null,
			});
			toast.success(selected ? "池设置已保存" : `已新建「${name}」`);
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
			width={480}
			closable={!saving}
			onCancel={close}
			open={open}
			title={selected ? "池设置" : "新建人才池"}
		>
			<Form
				className="min-h-0 flex-auto gap-0"
				layout="vertical"
				onFormSubmit={save}
			>
				<ModalBody className="flex flex-col gap-5">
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
						<RadioGroup
							aria-label="可见范围"
							className="flex flex-wrap gap-x-4 gap-y-2"
							disabled={saving}
							onChange={(next) => {
								if (next === "org") organizations.request();
								editDraft({ visibility: next === "org" ? "org" : "public" });
							}}
							value={draft.visibility}
						>
							<Radio value="public">所有已开通人才池的账号</Radio>
							<Radio value="org">按部门授权</Radio>
						</RadioGroup>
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
						{selected ? "保存" : "新建"}
					</Button>
				</ModalFooter>
			</Form>
		</Modal>
	);
}
