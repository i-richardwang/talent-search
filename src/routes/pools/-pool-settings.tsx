import { useEffect, useState } from "react";
import { OrgPicker } from "#/components/org-picker";
import { Button } from "#/components/ui/button";
import { Form } from "#/components/ui/form";
import { Input } from "#/components/ui/input";
import { ModalFooter } from "#/components/ui/modal";
import { Segmented } from "#/components/ui/segmented";
import { Text } from "#/components/ui/text";
import { toast } from "#/components/ui/toast";
import type { OrgNode } from "#/lib/org";
import type { PoolSummary } from "#/server/talent-pools";

export function PoolSettings({
	selected,
	loadOrgs,
	onSave,
	onCancel,
	onDone,
}: {
	selected?: PoolSummary;
	loadOrgs: () => Promise<OrgNode[]>;
	onSave: (input: {
		id?: string;
		name: string;
		org: string | null;
	}) => Promise<void>;
	onCancel?: () => void;
	onDone?: () => void;
}) {
	const [mode, setMode] = useState<"edit" | "new">(selected ? "edit" : "new");
	return (
		<div className="flex flex-col">
			{selected && (
				<div className="px-4 pb-4">
					<Segmented
						aria-label="管理方式"
						block
						onChange={setMode}
						options={[
							{ value: "edit", label: "调整所选池" },
							{ value: "new", label: "新建人才池" },
						]}
						value={mode}
					/>
				</div>
			)}
			<PoolForm
				key={mode}
				loadOrgs={loadOrgs}
				onCancel={onCancel}
				onDone={onDone}
				onSave={onSave}
				selected={mode === "edit" ? selected : undefined}
			/>
		</div>
	);
}

function PoolForm({
	selected,
	loadOrgs,
	onSave,
	onCancel,
	onDone,
}: {
	selected?: PoolSummary;
	loadOrgs: () => Promise<OrgNode[]>;
	onSave: (input: {
		id?: string;
		name: string;
		org: string | null;
	}) => Promise<void>;
	onCancel?: () => void;
	onDone?: () => void;
}) {
	const [visibility, setVisibility] = useState<"public" | "org">(
		selected?.org_path ? "org" : "public",
	);
	const [org, setOrg] = useState(selected?.org_path ?? "");
	const [tree, setTree] = useState<OrgNode[] | null>(null);
	const [saving, setSaving] = useState(false);

	useEffect(() => {
		if (visibility !== "org") return;
		let alive = true;
		loadOrgs()
			.then((nodes) => {
				if (alive) setTree(nodes);
			})
			.catch((e) => {
				if (alive)
					toast.error(e instanceof Error ? e.message : "组织目录未加载");
			});
		return () => {
			alive = false;
		};
	}, [visibility, loadOrgs]);

	return (
		<Form
			className="gap-0"
			layout="vertical"
			onFormSubmit={async (fields) => {
				if (saving || (visibility === "org" && !org)) return;
				const name = String(fields.name ?? "").trim();
				if (!name) return void toast.error("请输入人才池名称");
				setSaving(true);
				try {
					await onSave({
						id: selected?.id,
						name,
						org: visibility === "org" ? org : null,
					});
					toast.success("人才池已保存");
					onDone?.();
				} catch (e) {
					toast.error(e instanceof Error ? e.message : "人才池未保存");
				} finally {
					setSaving(false);
				}
			}}
		>
			<div className="flex flex-col gap-5 px-4 pb-4">
				{selected && (
					<Text className="tabular-nums" size="xs" type="tertiary">
						{selected.creator} · 创建于 {selected.created}
					</Text>
				)}
				<Form.Field label="池名" name="name">
					<Input
						defaultValue={selected?.name ?? ""}
						disabled={saving}
						maxLength={100}
						name="name"
						placeholder="例如：算法储备池"
						required
					/>
				</Form.Field>
				<Form.Field
					desc="默认对所有登录账号可见；按部门授权时，仅该部门及持有上级范围的账号可见"
					label="可见范围"
				>
					<Segmented
						aria-label="可见范围"
						block
						onChange={setVisibility}
						options={[
							{ value: "public", label: "所有登录账号" },
							{ value: "org", label: "按部门授权" },
						]}
						value={visibility}
					/>
				</Form.Field>
				{visibility === "org" && (
					<Form.Field label="所属部门">
						<OrgPicker
							disabled={saving}
							onChange={(paths) => setOrg(paths[0] ?? "")}
							single
							tree={tree}
							value={org ? [org] : []}
						/>
					</Form.Field>
				)}
			</div>

			<ModalFooter sticky>
				{onCancel && (
					<Button disabled={saving} onClick={onCancel}>
						取消
					</Button>
				)}
				<Button
					disabled={visibility === "org" && !org}
					htmlType="submit"
					loading={saving}
					type="primary"
				>
					保存人才池
				</Button>
			</ModalFooter>
		</Form>
	);
}
