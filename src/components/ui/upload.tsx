"use client";

import { InboxIcon, PaperclipIcon, UploadIcon, XIcon } from "lucide-react";
import {
	type ComponentProps,
	type DragEvent,
	type ReactNode,
	useRef,
	useState,
} from "react";
import { cn } from "#/lib/utils";
import { ActionIcon } from "./action-icon";
import { Icon } from "./icon";

/*
 * 拖拽与点击上传区：虚线描边、淡底、拖入与悬停态反馈，以及带体积和移除动作的已选文件清单。
 * 选入时按 (name, size, lastModified) 去重，并按 accept 与 maxBytes 就地过滤并报告原因。
 * `UploadDropZone` 让一整块区域都能拖进文件，拖入时盖一层同样的拖入态。
 */

function fileKey(file: File) {
	return `${file.name}:${file.size}:${file.lastModified}`;
}

function formatSize(bytes: number) {
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
	return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function matchesAccept(file: File, accept?: string) {
	if (!accept) return true;
	const tokens = accept
		.split(",")
		.map((part) => part.trim().toLowerCase())
		.filter(Boolean);
	if (tokens.length === 0) return true;
	const name = file.name.toLowerCase();
	const mime = file.type.toLowerCase();
	return tokens.some((token) => {
		if (token.startsWith(".")) return name.endsWith(token);
		if (token.endsWith("/*")) return mime.startsWith(token.slice(0, -1));
		return mime === token;
	});
}

interface UploadProps {
	accept?: string;
	className?: string;
	description?: ReactNode;
	disabled?: boolean;
	files?: readonly File[];
	/** 单文件字节上限；超出时通过 `onReject` 报告，不加入列表。 */
	maxBytes?: number;
	multiple?: boolean;
	onFiles: (files: File[]) => void;
	onReject?: (reason: string) => void;
	onRemove?: (index: number) => void;
	title?: ReactNode;
}

export function Upload({
	accept,
	className,
	description,
	disabled = false,
	files = [],
	maxBytes,
	multiple = false,
	onFiles,
	onReject,
	onRemove,
	title = "点击或拖拽文件到此处上传",
}: UploadProps) {
	const inputRef = useRef<HTMLInputElement>(null);
	const [dragging, setDragging] = useState(false);

	function pick(list: FileList | null) {
		if (!list || list.length === 0 || disabled) return;
		const existing = new Set(files.map(fileKey));
		const accepted: File[] = [];
		const wrongType: string[] = [];
		const tooLarge: string[] = [];
		for (const file of list) {
			if (!matchesAccept(file, accept)) {
				wrongType.push(file.name);
				continue;
			}
			if (maxBytes && file.size > maxBytes) {
				tooLarge.push(file.name);
				continue;
			}
			const key = fileKey(file);
			if (existing.has(key)) continue;
			existing.add(key);
			accepted.push(file);
			if (!multiple) break;
		}
		if (wrongType.length || tooLarge.length) {
			const parts: string[] = [];
			if (wrongType.length) parts.push(`不支持的格式：${wrongType.join("、")}`);
			if (tooLarge.length && maxBytes)
				parts.push(`超过 ${formatSize(maxBytes)} 上限：${tooLarge.join("、")}`);
			onReject?.(parts.join("；"));
		}
		if (accepted.length > 0) onFiles(accepted);
	}

	function onDragOver(event: DragEvent<HTMLButtonElement>) {
		event.preventDefault();
		if (!disabled && !dragging) setDragging(true);
	}

	function onDragLeave(event: DragEvent<HTMLButtonElement>) {
		if (!event.currentTarget.contains(event.relatedTarget as Node | null))
			setDragging(false);
	}

	function onDrop(event: DragEvent<HTMLButtonElement>) {
		event.preventDefault();
		setDragging(false);
		if (disabled) return;
		pick(event.dataTransfer.files);
	}

	return (
		<div className={cn("ui-upload", className)}>
			<input
				accept={accept}
				className="sr-only"
				disabled={disabled}
				multiple={multiple}
				onChange={(event) => {
					pick(event.target.files);
					event.target.value = "";
				}}
				ref={inputRef}
				tabIndex={-1}
				type="file"
			/>
			<button
				className="ui-upload-dragger"
				data-dragging={dragging ? "" : undefined}
				disabled={disabled}
				onClick={() => inputRef.current?.click()}
				onDragLeave={onDragLeave}
				onDragOver={onDragOver}
				onDrop={onDrop}
				type="button"
			>
				<span className="ui-upload-icon">
					<Icon icon={InboxIcon} size={36} />
				</span>
				<span className="ui-upload-title">{title}</span>
				{description && <span className="ui-upload-desc">{description}</span>}
			</button>
			{files.length > 0 && (
				<ul className="ui-upload-list">
					{files.map((file, index) => (
						<li className="ui-upload-item" key={fileKey(file)}>
							<Icon
								className="ui-upload-item-icon"
								icon={PaperclipIcon}
								size={14}
							/>
							<span className="ui-upload-item-name" title={file.name}>
								{file.name}
							</span>
							<span className="ui-upload-item-size">
								{formatSize(file.size)}
							</span>
							{onRemove && !disabled && (
								<ActionIcon
									icon={XIcon}
									onClick={() => onRemove(index)}
									size="small"
									title={`移除 ${file.name}`}
								/>
							)}
						</li>
					))}
				</ul>
			)}
		</div>
	);
}

/**
 * 整块区域都能拖进文件：拖着文件进来时盖一层和上传区拖入态一样的面，写明松开会怎样。
 * 选哪些文件、传到哪里归调用处；`disabled` 时拖进来什么都不发生。
 */
export function UploadDropZone({
	children,
	className,
	disabled = false,
	onFiles,
	hint,
	"aria-label": label,
	...props
}: Omit<ComponentProps<"section">, "onDrop" | "aria-label"> & {
	/** 这一块是什么，读屏把它读成一个区域。 */
	"aria-label": string;
	disabled?: boolean;
	onFiles: (files: File[]) => void;
	/** 拖进来时盖住的那一面上写的话。 */
	hint: ReactNode;
}) {
	// 拖过子元素时进出事件成对触发，数层数才知道是不是真的离开了
	const depth = useRef(0);
	const [dragging, setDragging] = useState(false);
	const carriesFiles = (event: DragEvent) =>
		!disabled && event.dataTransfer.types.includes("Files");
	return (
		<section
			aria-label={label}
			className={cn("ui-upload-drop-zone", className)}
			onDragEnter={(event) => {
				if (!carriesFiles(event)) return;
				event.preventDefault();
				depth.current += 1;
				setDragging(true);
			}}
			onDragLeave={(event) => {
				if (!carriesFiles(event)) return;
				depth.current = Math.max(0, depth.current - 1);
				if (depth.current === 0) setDragging(false);
			}}
			onDragOver={(event) => {
				if (!carriesFiles(event)) return;
				event.preventDefault();
				event.dataTransfer.dropEffect = "copy";
			}}
			onDrop={(event) => {
				if (!carriesFiles(event)) return;
				event.preventDefault();
				depth.current = 0;
				setDragging(false);
				const files = Array.from(event.dataTransfer.files);
				if (files.length) onFiles(files);
			}}
			{...props}
		>
			{children}
			{dragging && (
				<div className="ui-upload-drop-overlay">
					<span className="ui-upload-icon">
						<Icon icon={UploadIcon} size={36} />
					</span>
					<span className="ui-upload-title">{hint}</span>
				</div>
			)}
		</section>
	);
}
