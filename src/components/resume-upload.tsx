import { useBlocker } from "@tanstack/react-router";
import { UploadIcon } from "lucide-react";
import { useId, useState } from "react";
import { emptyTouch, TouchFields } from "#/components/touch-fields";
import { Alert } from "#/components/ui/alert";
import { Block } from "#/components/ui/block";
import { Button } from "#/components/ui/button";
import { Collapsible, CollapsibleTrigger } from "#/components/ui/collapsible";
import { Form } from "#/components/ui/form";
import { Modal, ModalBody, ModalFooter } from "#/components/ui/modal";
import { Progress } from "#/components/ui/progress";
import { Text } from "#/components/ui/text";
import { toast } from "#/components/ui/toast";
import { Upload } from "#/components/ui/upload";
import { optionalTouchSchema, type Touch } from "#/ingestion/touch";
import { orgLabel } from "#/lib/org";
import { addResume } from "#/server/talent-functions";
import { Radio, RadioGroup } from "./ui/radio";
export async function submitResume(
	poolId: string,
	file: File,
	touch: Touch | null,
) {
	const form = new FormData();
	form.set("pool", poolId);
	form.set("file", file);
	form.set("notes", touch?.notes ?? "");
	if (touch?.intent) form.set("intent", touch.intent);
	if (touch?.nextFollowUp) form.set("nextFollowUp", touch.nextFollowUp);
	if (touch?.touched) form.set("touched", touch.touched);
	await addResume({ data: form });
}
type UploadPool = { id: string; name: string; org_path?: string | null };

const MAX_PDF_BYTES = 20 * 1024 * 1024;

type UploadProgress = {
	done: number;
	total: number;
	current: string;
};

export function ResumeUpload({
	selected: initial,
	successHint,
	options,
	afterClose,
	onUpload,
	refreshImports,
}: {
	successHint?: string;
	selected: UploadPool;
	options?: UploadPool[];
	afterClose: (uploadedPool: string | null) => void;
	onUpload: (poolId: string, file: File, touch: Touch | null) => Promise<void>;
	refreshImports: () => Promise<void> | void;
}) {
	const [poolId, setPoolId] = useState(initial.id);
	const selected = options?.find((p) => p.id === poolId) ?? initial;
	const touchPanel = useId();
	const [outcome, setOutcome] = useState<"open" | "complete" | "cancelled">(
		"open",
	);
	const [files, setFiles] = useState<File[]>([]);
	const [showTouch, setShowTouch] = useState(false);
	const [touch, setTouch] = useState(emptyTouch);
	const [uploadError, setUploadError] = useState("");
	const [progress, setProgress] = useState<UploadProgress | null>(null);
	const uploading = progress !== null;
	const parsedTouch = optionalTouchSchema.safeParse(touch);
	const invalidTouch = !parsedTouch.success;

	useBlocker({
		disabled: !uploading,
		enableBeforeUnload: uploading,
		shouldBlockFn: () => uploading,
	});

	function close() {
		setOutcome("cancelled");
	}

	async function upload() {
		if (!files.length || uploading || !parsedTouch.success) return;
		setUploadError("");
		const failed: File[] = [];
		const total = files.length;
		try {
			for (const [index, file] of files.entries()) {
				setProgress({ current: file.name, done: index, total });
				try {
					await onUpload(selected.id, file, parsedTouch.data);
				} catch {
					failed.push(file);
				}
			}
			const submitted = total - failed.length;
			if (submitted > 0)
				toast.success(
					[`${submitted} 份简历已提交`, successHint].filter(Boolean).join("，"),
				);
			if (failed.length === 0) {
				setOutcome("complete");
				return;
			}
			setFiles(failed);
			setUploadError(`上传失败：${failed.map((file) => file.name).join("、")}`);
			if (submitted > 0) {
				try {
					await refreshImports();
				} catch {
					toast.error("导入记录未能刷新");
				}
			}
		} finally {
			setProgress(null);
		}
	}

	return (
		<Modal
			afterClose={() => afterClose(outcome === "complete" ? selected.id : null)}
			className="max-w-lg"
			closable={!uploading}
			onCancel={close}
			open={outcome === "open"}
			title={`上传简历 · ${selected.name}`}
		>
			<Form
				className="min-h-0 flex-auto gap-0"
				layout="vertical"
				onFormSubmit={() => {
					void upload();
				}}
			>
				<ModalBody className="flex flex-col gap-5">
					{options ? (
						<fieldset className="min-w-0">
							<legend className="mb-2 text-sm font-medium">所属人才池</legend>
							<RadioGroup
								aria-label="目标人才池"
								disabled={uploading}
								value={selected.id}
								onChange={setPoolId}
								className="flex flex-wrap gap-3"
							>
								{options.map((p) => (
									<Radio aria-label={p.name} key={p.id} value={p.id}>
										{p.name}
									</Radio>
								))}
							</RadioGroup>
						</fieldset>
					) : (
						<Text size="sm" type="secondary">
							可见范围：
							{selected.org_path
								? orgLabel(selected.org_path)
								: "所有已开通人才池的账号"}
						</Text>
					)}

					<Form.Field
						desc="支持多选或拖拽 PDF，每份不超过 20 MB、120 页"
						label="PDF 简历"
					>
						<Upload
							accept="application/pdf,.pdf"
							description="点击选择或拖拽 PDF 文件到此处"
							disabled={uploading}
							files={files}
							maxBytes={MAX_PDF_BYTES}
							multiple
							onFiles={(added) => {
								setUploadError("");
								setFiles((prev) => [...prev, ...added]);
							}}
							onReject={setUploadError}
							onRemove={(index) =>
								setFiles((prev) => prev.filter((_, i) => i !== index))
							}
							title="上传候选人简历"
						/>
					</Form.Field>

					{progress && (
						<Block gap={8} padding={12} variant="filled">
							<div className="flex items-baseline justify-between gap-2 text-xs tabular-nums">
								<span className="min-w-0 truncate text-fg">
									正在上传：{progress.current}
								</span>
								<span className="shrink-0 text-fg-secondary">
									{progress.done} / {progress.total}
								</span>
							</div>
							<Progress
								aria-label="简历上传进度"
								max={progress.total}
								value={progress.done}
							/>
						</Block>
					)}

					<div>
						<CollapsibleTrigger
							disabled={uploading}
							onOpenChange={setShowTouch}
							open={showTouch}
							panelId={touchPanel}
						>
							附带联系记录（选填）
						</CollapsibleTrigger>
						<Collapsible id={touchPanel} open={showTouch}>
							<Block className="mt-2" gap={12} padding={16} variant="outlined">
								<TouchFields
									disabled={uploading}
									error={parsedTouch.error?.issues[0]?.message}
									onChange={setTouch}
									value={touch}
								/>
								<Text size="xs" type="tertiary">
									批量上传时，每份简历分别记入这条联系记录。
								</Text>
							</Block>
						</Collapsible>
					</div>

					{uploadError && (
						<Alert
							onClose={() => setUploadError("")}
							title={uploadError}
							type="error"
						/>
					)}
				</ModalBody>

				<ModalFooter bordered>
					<Button disabled={uploading} onClick={close}>
						取消
					</Button>
					<Button
						disabled={files.length === 0 || invalidTouch}
						htmlType="submit"
						icon={UploadIcon}
						loading={uploading}
						type="primary"
					>
						{uploading
							? "正在上传…"
							: files.length > 0
								? `上传 ${files.length} 份简历`
								: "上传简历"}
					</Button>
				</ModalFooter>
			</Form>
		</Modal>
	);
}
