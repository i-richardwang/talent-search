import { type ReactNode, useState } from "react";
import { MAX_PDF_BYTES, uploadedNotice } from "#/components/resume-upload";
import { Button } from "#/components/ui/button";
import { TaskDock, TaskDockItem } from "#/components/ui/task-dock";
import { toast } from "#/components/ui/toast";
import { UploadDropZone } from "#/components/ui/upload";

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

/**
 * 人才池这一页整页都能拖进 PDF 简历：一份一份传到 `pool`，右下角一块列出每份传得怎样，
 * 传完可以去「导入与确认」看读的结果。`pool` 为空时拖进来什么都不发生。
 */
export function ResumeDrop({
	pool,
	upload,
	onUploaded,
	onShowImports,
	className,
	children,
}: {
	pool: { id: string; name: string } | null;
	upload: (poolId: string, file: File) => Promise<void>;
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
		if (!pool) return;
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
				await upload(pool.id, item.file);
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
			aria-label="人才池"
			className={className}
			disabled={!pool}
			onFiles={(files) => void drop(files)}
			hint={pool && `松开即可上传到「${pool.name}」`}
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
