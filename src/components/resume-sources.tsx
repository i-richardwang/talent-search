import { useRouter } from "@tanstack/react-router";
import { DownloadIcon, EllipsisIcon, EyeIcon, TrashIcon } from "lucide-react";
import { useId, useState } from "react";
import { ActionIcon } from "#/components/ui/action-icon";
import { Block } from "#/components/ui/block";
import { Collapsible, CollapsibleTrigger } from "#/components/ui/collapsible";
import {
	DropdownMenuPopup,
	DropdownMenuPortal,
	DropdownMenuPositioner,
	DropdownMenuRoot,
	DropdownMenuTrigger,
	renderDropdownMenuItems,
} from "#/components/ui/dropdown-menu";
import { confirmModal } from "#/components/ui/modal";
import { Tabs } from "#/components/ui/tabs";
import { Tag } from "#/components/ui/tag";
import { Text } from "#/components/ui/text";
import { toast } from "#/components/ui/toast";
import { dots } from "#/lib/format";
import type { ResumeSource } from "#/server/resume-files";
import { dropMember } from "#/server/talent-functions";
import { PersonContacts } from "./person-contacts";
import { usePoolPermissions } from "./pool-permissions";
import { ResumeUpload, submitResume } from "./resume-upload";
import { Button } from "./ui/button";

export function sourceTab(sources: readonly ResumeSource[]) {
	const count = sources.filter((source) => source.has_file).length;
	const label = count
		? `简历原件 · ${count}`
		: sources.length
			? `档案来源 · ${sources.length}`
			: "简历原件";
	return { label, hasFiles: count > 0 };
}

/** 简历原件的预览与下载地址，沿用统一资料授权与审计端点。 */
export function resumeUrl(id: string, download = false) {
	return `/api/resumes/${encodeURIComponent(id)}${download ? "?download" : ""}`;
}

/** 各池的最新原件对应可上传新版的目标池。 */
export function ProfileResumeUpload({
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
			successHint="可在「外部人才池 → 我的导入记录」查看解析进度"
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

export function ResumeSources({
	items,
	personId,
	embedPreview = false,
}: {
	items: ResumeSource[];
	personId: string;
	/** 启用内嵌 PDF 预览与版本切换工具栏，供独立档案页左栏使用。 */
	embedPreview?: boolean;
}) {
	const { operate } = usePoolPermissions();
	const [upload, setUpload] = useState(false);
	const [pickedId, setPickedId] = useState<string | null>(null);
	if (!items.length)
		return (
			<Text size="sm" type="tertiary">
				暂无可查看的简历原件。
			</Text>
		);
	const fileItems = items.filter((s) => s.has_file);
	const active =
		(pickedId ? fileItems.find((s) => s.id === pickedId) : undefined) ??
		fileItems.find((s) => s.latest) ??
		fileItems[0];
	const canUpload = operate && items.some((s) => s.latest);
	return (
		<section className="flex flex-col gap-3" aria-label="简历原件">
			{embedPreview && active ? (
				<div className="flex flex-col gap-2">
					<div className="flex flex-wrap items-center justify-between gap-2">
						<div className="min-w-0 flex-1">
							{fileItems.length > 1 ? (
								<Tabs
									activeKey={active.id}
									items={fileItems.map((item) => ({
										key: item.id,
										label: (
											<span className="inline-flex max-w-44 items-center gap-1.5">
												<span className="truncate">{item.filename}</span>
												{item.latest && (
													<span className="shrink-0 text-fg-tertiary text-xs">
														最新
													</span>
												)}
											</span>
										),
									}))}
									onChange={setPickedId}
									variant="rounded"
								/>
							) : (
								<Text className="truncate" size="sm" weight="medium">
									{active.filename}
								</Text>
							)}
						</div>
						<div className="flex shrink-0 items-center gap-1">
							<ActionIcon
								icon={EyeIcon}
								render={
									<a
										href={resumeUrl(active.id)}
										rel="noreferrer"
										target="_blank"
									/>
								}
								size="small"
								title="在新标签打开原件"
							/>
							<ActionIcon
								icon={DownloadIcon}
								render={<a href={resumeUrl(active.id, true)} />}
								size="small"
								title="下载原件"
							/>
							{canUpload && (
								<Button
									size="small"
									type="fill"
									onClick={() => setUpload(true)}
								>
									上传新版简历
								</Button>
							)}
						</div>
					</div>
					<iframe
						className="h-[70vh] min-h-[30rem] w-full rounded-md border border-border-secondary bg-canvas"
						src={resumeUrl(active.id)}
						title={active.filename}
					/>
				</div>
			) : (
				canUpload && (
					<div className="flex justify-end">
						<Button size="small" type="fill" onClick={() => setUpload(true)}>
							上传新版简历
						</Button>
					</div>
				)
			)}
			{canUpload && upload && (
				<ProfileResumeUpload
					items={items}
					afterClose={() => setUpload(false)}
				/>
			)}
			<div className="flex flex-col gap-2">
				{items.map((s) => (
					<Source key={s.id} personId={personId} s={s} />
				))}
			</div>
		</section>
	);
}

function Source({ s, personId }: { s: ResumeSource; personId: string }) {
	const router = useRouter();
	const id = useId();
	const [periods, setPeriods] = useState(false);

	function confirmRemove() {
		confirmModal({
			title: "从这个人才池移除？",
			content: `将移除这名成员在「${s.pool}」中的简历和联系方式。若其他池或人事档案仍引用此人，共享联系记录将保留。此操作无法撤销。`,
			okText: "移出人才池",
			onOk: async () => {
				try {
					await dropMember({
						data: { pool: s.pool_id, person: personId },
					});
					toast.success(`已移出「${s.pool}」`);
					await router.invalidate();
				} catch (e) {
					toast.error("未能移出人才池，请稍后重试");
					throw e;
				}
			},
		});
	}

	return (
		<Block gap={8} padding={12} variant="outlined">
			<div className="flex items-start justify-between gap-2">
				<div className="flex min-w-0 flex-col gap-1">
					<div className="flex flex-wrap items-center gap-1.5">
						<Text className="break-all" size="sm" weight="medium">
							{s.filename}
						</Text>
						<Tag size="small" variant="filled">
							{s.pool}
						</Tag>
						{s.source_kind === "recruiting_batch" && (
							<Tag size="small" variant="filled">
								批量导入
							</Tag>
						)}
						{s.latest && (
							<Tag
								className="bg-fill-secondary text-fg"
								size="small"
								variant="filled"
							>
								最新
							</Tag>
						)}
					</div>
					<Text className="tabular-nums" size="xs" type="tertiary">
						{dots(
							s.day,
							s.uploader &&
								(s.source_kind === "recruiting_batch"
									? `${s.uploader} 导入`
									: `${s.uploader} 上传`),
						)}
					</Text>
				</div>

				<div className="flex shrink-0 items-center gap-0.5">
					{s.has_file && (
						<>
							<ActionIcon
								icon={EyeIcon}
								render={
									<a href={resumeUrl(s.id)} rel="noreferrer" target="_blank" />
								}
								size="small"
								title="预览原件"
							/>
							<ActionIcon
								icon={DownloadIcon}
								render={<a href={resumeUrl(s.id, true)} />}
								size="small"
								title="下载原件"
							/>
						</>
					)}
					{s.latest && s.can_remove && (
						<DropdownMenuRoot>
							<DropdownMenuTrigger>
								<ActionIcon icon={EllipsisIcon} size="small" title="更多操作" />
							</DropdownMenuTrigger>
							<DropdownMenuPortal>
								<DropdownMenuPositioner align="end">
									<DropdownMenuPopup>
										{renderDropdownMenuItems([
											{
												danger: true,
												icon: TrashIcon,
												key: "remove",
												label: `移出「${s.pool}」`,
												onClick: confirmRemove,
											},
										])}
									</DropdownMenuPopup>
								</DropdownMenuPositioner>
							</DropdownMenuPortal>
						</DropdownMenuRoot>
					)}
				</div>
			</div>

			{s.latest && Object.values(s.contacts).some(Boolean) && (
				<PersonContacts contacts={s.contacts} />
			)}

			{s.periods.length > 0 && (
				<div>
					<CollapsibleTrigger
						onOpenChange={setPeriods}
						open={periods}
						panelId={`${id}-periods`}
					>
						简历登记的任职时间（{s.periods.length}）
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
