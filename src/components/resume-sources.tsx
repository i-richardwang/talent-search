import { useRouter } from "@tanstack/react-router";
import {
	DownloadIcon,
	EllipsisIcon,
	EyeIcon,
	FileTextIcon,
	MailIcon,
	MessageCircleIcon,
	PhoneIcon,
	TrashIcon,
} from "lucide-react";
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
import { Icon } from "#/components/ui/icon";
import { confirmModal } from "#/components/ui/modal";
import { Tag } from "#/components/ui/tag";
import { Text } from "#/components/ui/text";
import { toast } from "#/components/ui/toast";
import { dots } from "#/lib/format";
import { cn } from "#/lib/utils";
import { dropMember } from "#/server/talent-functions";
import { usePoolPermissions } from "./pool-permissions";
import { ResumeUpload, submitResume } from "./resume-upload";
import { Button } from "./ui/button";
import { CopyButton } from "./ui/copy-button";

type Sources = Awaited<
	ReturnType<typeof import("#/server/resume-files").sourcesFor>
>;

export function ResumeSources({
	items,
	personId,
	variant = "pane",
}: {
	items: Sources;
	personId: string;
	/** `pane` 对齐工作台右栏带图标小节，`drawer` 对齐数据页抽屉的 `DetailSection`。 */
	variant?: "pane" | "drawer";
}) {
	const { operate } = usePoolPermissions();
	const [upload, setUpload] = useState(false);
	const router = useRouter();
	const pools = items
		.filter((s) => s.latest)
		.map((s) => ({ id: s.pool_id, name: s.pool }));
	if (!items.length) return null;
	const drawer = variant === "drawer";
	return (
		<section className="flex flex-col gap-2">
			<h3
				className={cn(
					"flex",
					drawer ? "items-baseline gap-1.5" : "items-center gap-2 px-2 py-1",
				)}
			>
				{!drawer && (
					<Icon className="text-fg-tertiary" icon={FileTextIcon} size={16} />
				)}
				<Text size="sm" type="secondary" weight="medium">
					简历原件
				</Text>
				<Text className="tabular-nums" size="xs" type="quaternary">
					{items.length} 份
				</Text>
			</h3>
			{operate && pools[0] && (
				<div>
					<Button size="small" onClick={() => setUpload(true)}>
						上传新版简历
					</Button>
					{upload && (
						<ResumeUpload
							successHint="可在「外部人才池 → 我的导入记录」查看解析进度"
							selected={pools[0]}
							options={pools}
							onUpload={submitResume}
							refreshImports={() => router.invalidate()}
							afterClose={(complete) => {
								setUpload(false);
								if (complete) void router.invalidate();
							}}
						/>
					)}
				</div>
			)}
			<div className="flex flex-col gap-2">
				{items.map((s) => (
					<Source key={s.id} personId={personId} s={s} />
				))}
			</div>
		</section>
	);
}

function Source({ s, personId }: { s: Sources[number]; personId: string }) {
	const router = useRouter();
	const id = useId();
	const [periods, setPeriods] = useState(false);

	const contacts = [
		s.contacts.phone && {
			icon: PhoneIcon,
			kind: "phone",
			text: s.contacts.phone,
		},
		s.contacts.email && {
			icon: MailIcon,
			kind: "email",
			text: s.contacts.email,
		},
		s.contacts.wechat && {
			icon: MessageCircleIcon,
			kind: "wechat",
			text: s.contacts.wechat,
		},
	].filter(
		(item): item is { icon: typeof PhoneIcon; kind: string; text: string } =>
			Boolean(item),
	);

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
						<Tag size="small">{s.pool}</Tag>
						{s.latest && (
							<Tag size="small" variant="outlined">
								最新
							</Tag>
						)}
					</div>
					<Text className="tabular-nums" size="xs" type="tertiary">
						{dots(s.day, s.uploader && `${s.uploader} 上传`)}
					</Text>
				</div>

				<div className="flex shrink-0 items-center gap-0.5">
					<ActionIcon
						icon={EyeIcon}
						render={
							<a
								href={`/api/resumes/${s.id}`}
								rel="noreferrer"
								target="_blank"
							/>
						}
						size="small"
						title="预览原件"
					/>
					<ActionIcon
						icon={DownloadIcon}
						render={<a href={`/api/resumes/${s.id}?download`} />}
						size="small"
						title="下载原件"
					/>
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

			{s.latest && contacts.length > 0 && (
				<div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-fg-secondary text-xs">
					{contacts.map(({ icon, kind, text }) => (
						<span className="inline-flex items-center gap-1.5" key={kind}>
							<Icon className="text-fg-tertiary" icon={icon} size={14} />
							<span className="tabular-nums">{text}</span>
							<CopyButton
								size="small"
								content={text}
								title={`复制${{ phone: "手机号", email: "邮箱", wechat: "微信" }[kind] ?? "联系方式"}`}
							/>
						</span>
					))}
				</div>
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
