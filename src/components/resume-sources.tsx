import { useRouter } from "@tanstack/react-router";
import { DownloadIcon, ExternalLinkIcon, UploadIcon } from "lucide-react";
import { useId, useState } from "react";
import { ActionIcon } from "#/components/ui/action-icon";
import { Block } from "#/components/ui/block";
import { Collapsible, CollapsibleTrigger } from "#/components/ui/collapsible";
import { Empty } from "#/components/ui/empty";
import { Tabs } from "#/components/ui/tabs";
import { Tag } from "#/components/ui/tag";
import { Text } from "#/components/ui/text";
import { dots } from "#/lib/format";
import type { ResumeSource } from "#/server/resume-files";
import { usePoolPermissions } from "./pool-permissions";
import { ResumeUpload, submitResume } from "./resume-upload";
import { Button } from "./ui/button";

/** 简历原件的预览与下载地址，走统一的资料授权与审计端点。 */
function resumeUrl(id: string, download = false) {
	return `/api/resumes/${encodeURIComponent(id)}${download ? "?download" : ""}`;
}

/** 上传新版只能传到这个人已经在的池：每个池的最新一版就是可选的目标池。 */
function ProfileResumeUpload({
	items,
	afterClose,
}: {
	items: ResumeSource[];
	afterClose: () => void;
}) {
	const router = useRouter();
	const pools = items
		.filter((s) => s.latest)
		.map((s) => ({ id: s.pool_id, name: s.pool }));
	if (!pools[0]) return null;
	return (
		<ResumeUpload
			selected={pools[0]}
			options={pools}
			onUpload={submitResume}
			refreshImports={() => router.invalidate()}
			afterClose={(uploadedPool) => {
				afterClose();
				if (uploadedPool) void router.invalidate();
			}}
		/>
	);
}

/**
 * 简历原件：每份简历一张卡，最新的在上面；「上传新版简历」只在这里。联系方式和所在人才池
 * 在概要里，不在这里重复。
 */
export function ResumeSources({ items }: { items: ResumeSource[] }) {
	const { operate } = usePoolPermissions();
	const [upload, setUpload] = useState(false);
	const canUpload = operate && items.some((s) => s.latest);
	const uploadButton = canUpload && (
		<Button icon={UploadIcon} onClick={() => setUpload(true)} size="small">
			上传新版简历
		</Button>
	);
	return (
		<section aria-label="简历原件" className="flex flex-col gap-3">
			{items.length ? (
				<>
					{uploadButton && (
						<div className="flex justify-end">{uploadButton}</div>
					)}
					{items.map((s) => (
						<Source key={s.id} s={s} versioned={items.length > 1} />
					))}
				</>
			) : (
				<Empty
					description="在人才池里导入这个人的简历后，原件会出现在这里。"
					title="还没有简历原件"
				/>
			)}
			{upload && (
				<ProfileResumeUpload
					items={items}
					afterClose={() => setUpload(false)}
				/>
			)}
		</section>
	);
}

function Source({ s, versioned }: { s: ResumeSource; versioned: boolean }) {
	const id = useId();
	const [periods, setPeriods] = useState(false);
	return (
		<Block gap={8} padding={12} variant="outlined">
			<div className="flex items-start justify-between gap-2">
				<div className="flex min-w-0 flex-col gap-1">
					<div className="flex flex-wrap items-center gap-1.5">
						<Text className="break-all" size="sm" weight="medium">
							{s.filename}
						</Text>
						{versioned && s.latest && <Tag size="small">最新</Tag>}
						{s.source_kind === "recruiting_batch" && (
							<Tag size="small">批量导入</Tag>
						)}
					</div>
					<Text className="tabular-nums" size="xs" type="tertiary">
						{s.day}
					</Text>
				</div>
				{s.has_file && <FileActions id={s.id} />}
			</div>

			{s.periods.length > 0 && (
				<div>
					<CollapsibleTrigger
						onOpenChange={setPeriods}
						open={periods}
						panelId={`${id}-periods`}
					>
						简历上写的任职时间
					</CollapsibleTrigger>
					<Collapsible id={`${id}-periods`} open={periods}>
						<ul className="mt-1.5 flex flex-col gap-1 text-fg-secondary text-xs">
							{s.periods.map((e) => (
								<li
									className="flex flex-wrap items-baseline justify-between gap-x-2"
									key={[e.company, e.title, e.start, e.end].join("|")}
								>
									<span>{dots(e.company, e.title)}</span>
									<span className="text-fg-tertiary tabular-nums">
										{e.start} 至 {e.end}
									</span>
								</li>
							))}
						</ul>
					</Collapsible>
				</div>
			)}
		</Block>
	);
}

/** 一份原件的两个动作：在新标签页打开、下载。 */
function FileActions({ id }: { id: string }) {
	return (
		<div className="flex shrink-0 items-center gap-0.5">
			<ActionIcon
				icon={ExternalLinkIcon}
				render={<a href={resumeUrl(id)} rel="noreferrer" target="_blank" />}
				size="small"
				title="在新标签页打开"
			/>
			<ActionIcon
				icon={DownloadIcon}
				render={<a href={resumeUrl(id, true)} />}
				size="small"
				title="下载"
			/>
		</div>
	);
}

/** 有原件的几份简历；完整档案的「履历与原件对照」要用。 */
export function resumeFiles(items: readonly ResumeSource[]) {
	return items.filter((s) => s.has_file);
}

/**
 * 「履历与原件对照」右边那一栏：原件铺满这一栏的高，顶上一行换版本、在新标签页打开、下载。
 * 只在完整档案里，和履历左右并排。
 */
export function ResumePreview({ items }: { items: ResumeSource[] }) {
	const files = resumeFiles(items);
	const [pickedId, setPickedId] = useState<string | null>(null);
	const active =
		files.find((s) => s.id === pickedId) ??
		files.find((s) => s.latest) ??
		files[0];
	if (!active) return null;
	return (
		<section
			aria-label="简历原件"
			className="flex size-full min-h-0 flex-col gap-2"
		>
			<div className="flex items-center justify-between gap-2">
				<div className="min-w-0 flex-1">
					{files.length > 1 ? (
						<Tabs
							activeKey={active.id}
							items={files.map((item) => ({
								key: item.id,
								label: dots(item.day, item.filename),
							}))}
							onChange={setPickedId}
						/>
					) : (
						<Text ellipsis size="sm" weight="medium">
							{active.filename}
						</Text>
					)}
				</div>
				<FileActions id={active.id} />
			</div>
			<Block className="min-h-0 flex-1 overflow-hidden" variant="outlined">
				<iframe
					className="size-full"
					src={resumeUrl(active.id)}
					title={active.filename}
				/>
			</Block>
		</section>
	);
}
