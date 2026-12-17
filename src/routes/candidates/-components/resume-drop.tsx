import { type ReactNode, useState } from "react";
import { MAX_PDF_BYTES, uploadedNotice } from "#/components/resume-upload";
import { Button } from "#/components/ui/button";
import { TaskDock, TaskDockItem } from "#/components/ui/task-dock";
import { toast } from "#/components/ui/toast";
import { UploadDropZone } from "#/components/ui/upload";
import { type ProfileRange, PUBLIC_RANGE } from "#/kernel/visibility";

type Queued = {
	id: string;
	name: string;
	status: "uploading" | "done" | "error";
	error?: string;
};

function isPdf(file: File) {
	return (
		file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf")
	);
}

/** 拖进页面的简历一律全公司可见；要限定组织时走「上传简历」。 */
export function ResumeDrop({
	enabled,
	upload,
	onUploaded,
	onShowImports,
	className,
	children,
}: {
	enabled: boolean;
	upload: (range: ProfileRange, file: File) => Promise<void>;
	onUploaded: () => Promise<void> | void;
	onShowImports: () => void;
	className?: string;
	children: ReactNode;
}) {
	const [queue, setQueue] = useState<Queued[]>([]);

	function mark(id: string, next: Partial<Queued>) {
		setQueue((items) =>
			items.map((item) => (item.id === id ? { ...item, ...next } : item)),
		);
	}

	async function drop(files: File[]) {
		if (!enabled) return;
		const pdfs = files.filter(isPdf);
		if (!pdfs.length) return void toast.error("只能拖入 PDF 简历");
		const batch = pdfs.map((file): Queued & { file: File } => ({
			file,
			id: crypto.randomUUID(),
			name: file.name,
			...(file.size > MAX_PDF_BYTES
				? { error: "超过 20 MB", status: "error" }
				: { status: "uploading" }),
		}));
		setQueue((items) => [
			...batch.map(({ file: _, ...item }) => item),
			...items,
		]);
		let done = 0;
		for (const item of batch) {
			if (item.status === "error") continue;
			try {
				await upload(PUBLIC_RANGE, item.file);
				done += 1;
				mark(item.id, { status: "done" });
			} catch (error) {
				mark(item.id, {
					error: error instanceof Error ? error.message : "没有传上",
					status: "error",
				});
			}
		}
		if (done > 0) {
			toast.success(uploadedNotice(done));
			await onUploaded();
		}
	}

	const uploading = queue.filter((item) => item.status === "uploading").length;
	const done = queue.filter((item) => item.status === "done").length;
	const failed = queue.some((item) => item.status === "error");

	return (
		<UploadDropZone
			aria-label="外部人才库"
			className={className}
			disabled={!enabled}
			onFiles={(files) => void drop(files)}
			hint={enabled && "松开即可上传，默认全公司可见"}
		>
			{children}
			{queue.length > 0 && (
				<TaskDock
					action={
						<Button onClick={onShowImports} size="small" type="text">
							查看导入与确认
						</Button>
					}
					aria-label="简历上传"
					description={uploading > 0 ? `${done}/${queue.length}` : undefined}
					onDismiss={() => setQueue([])}
					status={uploading > 0 ? "running" : failed ? "error" : "success"}
					title={
						uploading > 0
							? "正在上传简历"
							: failed
								? "有简历没有传上"
								: "简历已上传"
					}
				>
					{queue.map((item) => (
						<TaskDockItem
							detail={
								item.status === "uploading"
									? "上传中"
									: item.status === "done"
										? "已上传"
										: (item.error ?? "没有传上")
							}
							error={item.status === "error"}
							key={item.id}
							title={item.name}
						/>
					))}
				</TaskDock>
			)}
		</UploadDropZone>
	);
}
