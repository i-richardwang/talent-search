import { UploadIcon } from "lucide-react";
import { useId, useState } from "react";
import { emptyTouch, TouchFields } from "#/components/touch-fields";
import { Alert } from "#/components/ui/alert";
import { Block } from "#/components/ui/block";
import { Button } from "#/components/ui/button";
import { Collapsible, CollapsibleTrigger } from "#/components/ui/collapsible";
import { Form } from "#/components/ui/form";
import { ModalFooter } from "#/components/ui/modal";
import { Text } from "#/components/ui/text";
import { toast } from "#/components/ui/toast";
import { Upload } from "#/components/ui/upload";
import { optionalTouchSchema, type Touch } from "#/ingestion/touch";
import type { PoolSummary } from "#/server/talent-pools";

const MAX_PDF_BYTES = 20 * 1024 * 1024;

export function ResumeUpload({
	selected,
	onCancel,
	onUpload,
	onUploaded,
}: {
	selected: PoolSummary;
	onCancel?: () => void;
	onUpload: (poolId: string, file: File, touch: Touch | null) => Promise<void>;
	onUploaded: (id: string) => Promise<void>;
}) {
	const touchPanel = useId();
	const [files, setFiles] = useState<File[]>([]);
	const [showTouch, setShowTouch] = useState(false);
	const [touch, setTouch] = useState(emptyTouch);
	const [uploadError, setUploadError] = useState("");
	const [uploading, setUploading] = useState(false);
	const parsedTouch = optionalTouchSchema.safeParse(touch);
	const invalidTouch = !parsedTouch.success;

	async function upload() {
		if (!files.length || uploading || !parsedTouch.success) return;
		setUploading(true);
		setUploadError("");
		try {
			const failed: File[] = [];
			for (const file of files) {
				try {
					await onUpload(selected.id, file, parsedTouch.data);
				} catch {
					failed.push(file);
				}
			}
			if (failed.length) {
				setFiles(failed);
				setUploadError(`上传失败：${failed.map((f) => f.name).join("、")}`);
			}
			if (failed.length < files.length) {
				toast.success(`${files.length - failed.length} 份简历已提交`);
				if (failed.length === 0) {
					setFiles([]);
					setTouch(emptyTouch);
				}
				await onUploaded(selected.id);
			}
		} catch (e) {
			toast.error(e instanceof Error ? e.message : "上传未完成");
		} finally {
			setUploading(false);
		}
	}

	return (
		<Form
			className="gap-0"
			layout="vertical"
			onFormSubmit={() => {
				void upload();
			}}
		>
			<div className="flex flex-col gap-5 px-4 pb-4">
				<Text size="sm" type="secondary">
					可见范围：{selected.org_path ?? "所有登录账号"}
				</Text>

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

				<div>
					<CollapsibleTrigger
						onOpenChange={setShowTouch}
						open={showTouch}
						panelId={touchPanel}
					>
						附带联系记录（选填）
					</CollapsibleTrigger>
					<Collapsible id={touchPanel} open={showTouch}>
						<Block className="mt-2" gap={12} padding={16} variant="outlined">
							<TouchFields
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
			</div>

			<ModalFooter sticky>
				{onCancel && (
					<Button disabled={uploading} onClick={onCancel}>
						取消
					</Button>
				)}
				<Button
					disabled={files.length === 0 || invalidTouch}
					htmlType="submit"
					icon={UploadIcon}
					loading={uploading}
					type="primary"
				>
					{files.length > 0 ? `上传 ${files.length} 份简历` : "上传简历"}
				</Button>
			</ModalFooter>
		</Form>
	);
}
