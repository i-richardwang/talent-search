import { useState } from "react";
import { Button } from "#/components/ui/button";
import { Input } from "#/components/ui/input";
import { Modal, ModalBody } from "#/components/ui/modal";
import type { Draft } from "../shared/tokens/draft";
import { ExportCode } from "./changes/export";
import { MAX_NAME, MAX_SCHEMES } from "./storage";

export function SaveSchemeDialog({
	count,
	onClose,
	onSave,
	open,
}: {
	count: number;
	onClose: () => void;
	onSave: (name: string) => void;
	open: boolean;
}) {
	const [name, setName] = useState("");
	const save = () => {
		if (!name.trim()) return;
		onSave(name.trim());
		setName("");
	};
	return (
		<Modal onCancel={onClose} open={open} title="保存方案">
			<ModalBody>
				<form
					className="flex flex-col gap-4"
					onSubmit={(event) => {
						event.preventDefault();
						save();
					}}
				>
					<p className="text-fg-secondary text-sm">
						保存在这台浏览器里，最多 {MAX_SCHEMES} 个。现在有 {count} 项修改。
					</p>
					<label className="flex flex-col gap-2 text-sm" htmlFor="scheme-name">
						方案名称
						<Input
							autoFocus
							id="scheme-name"
							maxLength={MAX_NAME}
							onChange={(event) => setName(event.target.value)}
							placeholder="例如：更紧凑的名单"
							value={name}
						/>
					</label>
					<Button
						block
						disabled={!name.trim()}
						htmlType="submit"
						type="primary"
					>
						保存方案
					</Button>
				</form>
			</ModalBody>
		</Modal>
	);
}

export function ExportDialog({
	draft,
	onClose,
	onNotice,
	open,
}: {
	draft: Draft;
	onClose: () => void;
	onNotice: (message: string) => void;
	open: boolean;
}) {
	return (
		<Modal onCancel={onClose} open={open} title="导出修改" width={640}>
			<ModalBody>
				<ExportCode draft={draft} onNotice={onNotice} />
			</ModalBody>
		</Modal>
	);
}
