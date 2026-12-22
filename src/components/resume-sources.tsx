import { useRouter } from "@tanstack/react-router";
import {
	DownloadIcon,
	ExternalLinkIcon,
	TrashIcon,
	UploadIcon,
} from "lucide-react";
import { useId, useState } from "react";
import { ActionIcon } from "#/components/ui/action-icon";
import { Block } from "#/components/ui/block";
import { Collapsible, CollapsibleTrigger } from "#/components/ui/collapsible";
import { Empty } from "#/components/ui/empty";
import { confirmModal } from "#/components/ui/modal";
import { Tabs } from "#/components/ui/tabs";
import { Tag } from "#/components/ui/tag";
import { Text } from "#/components/ui/text";
import { toast } from "#/components/ui/toast";
import { dots } from "#/kernel/format";
import type { ResumeSource } from "#/kernel/resume";
import {
	type ProfileRange,
	profileRangeOf,
	rangeNote,
} from "#/kernel/visibility";
import { deleteSource } from "#/surfaces/rpc/talent-functions";
import { ResumeUpload, submitResume } from "./resume-upload";
import { Button } from "./ui/button";
import { useViewerPermissions } from "./viewer-permissions";

function resumeUrl(id: string, download = false) {
	return `/api/resumes/${encodeURIComponent(id)}${download ? "?download" : ""}`;
}

function sourceRange(s: ResumeSource): ProfileRange {
	return profileRangeOf(s.visibility, s.org_path);
}

function ProfileResumeUpload({
	personId,
	range,
	afterClose,
}: {
	personId: string;
	range: ProfileRange;
	afterClose: () => void;
}) {
	const router = useRouter();
	return (
		<ResumeUpload
			afterClose={(uploaded) => {
				afterClose();
				if (uploaded) void router.invalidate();
			}}
			onUpload={(to, file, touch) => submitResume(to, file, touch, personId)}
			range={range}
			refreshImports={() => router.invalidate()}
		/>
	);
}

function removalNote(
	s: ResumeSource,
	items: readonly ResumeSource[],
	external: boolean,
) {
	const sameRange = items.filter(
		(i) => i.visibility === s.visibility && i.org_path === s.org_path,
	);
	const notes =
		external && items.length === 1
			? ["删除后，外部人才库里就看不到这个人了。"]
			: s.latest && sameRange.length > 1
				? ["删除后改用上一版的信息。"]
				: s.latest
					? ["这份资料带来的经历、学历和联系方式会一起去掉。"]
					: [];
	if (s.source_kind === "recruiting_batch")
		notes.push("这次导入的面试记录也会一起删除。");
	return [...notes, "删除后不能恢复。"].join("");
}

export function ResumeSources({
	personId,
	items,
	external,
}: {
	personId: string;
	items: ResumeSource[];
	external: boolean;
}) {
	const { abilities } = useViewerPermissions();
	const router = useRouter();
	const [upload, setUpload] = useState(false);
	const newest = items[0];
	const canUpload = abilities["pool:operate"] && newest !== undefined;

	function remove(s: ResumeSource) {
		const label = s.source_kind === "pdf_resume" ? "简历" : "导入档案";
		confirmModal({
			title: `删除这份${label}？`,
			content: removalNote(s, items, external),
			okText: "删除",
			onOk: async () => {
				try {
					await deleteSource({ data: { source: s.id } });
				} catch (error) {
					toast.error(
						error instanceof Error ? error.message : `没能删除这份${label}`,
					);
					throw error;
				}
				toast.success(`已删除这份${label}`);
				void router.invalidate();
			},
		});
	}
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
						<Source
							key={s.id}
							onRemove={s.can_remove ? () => remove(s) : undefined}
							s={s}
							versioned={items.length > 1}
						/>
					))}
				</>
			) : (
				<Empty
					description="在外部人才库上传这个人的简历后，原件会出现在这里。"
					title="还没有简历原件"
				/>
			)}
			{upload && newest && (
				<ProfileResumeUpload
					afterClose={() => setUpload(false)}
					personId={personId}
					range={sourceRange(newest)}
				/>
			)}
		</section>
	);
}

function Source({
	s,
	versioned,
	onRemove,
}: {
	s: ResumeSource;
	versioned: boolean;
	onRemove?: () => void;
}) {
	const id = useId();
	const [periods, setPeriods] = useState(false);
	const note = rangeNote(sourceRange(s));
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
						{note && <Tag size="small">{note}</Tag>}
					</div>
					<Text className="tabular-nums" size="xs" type="tertiary">
						{s.day}
					</Text>
				</div>
				<div className="flex shrink-0 items-center gap-0.5">
					{s.has_file && <FileActions id={s.id} />}
					{onRemove && (
						<ActionIcon
							icon={TrashIcon}
							onClick={onRemove}
							size="small"
							title={
								s.source_kind === "pdf_resume"
									? "删除该份简历"
									: "删除该份导入档案"
							}
						/>
					)}
				</div>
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

export function resumeFiles(items: readonly ResumeSource[]) {
	return items.filter((s) => s.has_file);
}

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
