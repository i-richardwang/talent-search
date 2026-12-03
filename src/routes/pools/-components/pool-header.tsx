import { Link, useNavigate } from "@tanstack/react-router";
import {
	FolderOpenIcon,
	Settings2Icon,
	SquarePenIcon,
	UploadIcon,
} from "lucide-react";
import { ActionIcon } from "#/components/ui/action-icon";
import { Button } from "#/components/ui/button";
import type { DropdownItem } from "#/components/ui/dropdown-menu";
import { PageHeader, PageHeaderMenu } from "#/routes/-components/page-header";

/**
 * 人才池这一页的页头：标题是正在看的池或页签。动作是在这个池里搜人、池设置和上传简历，
 * 窄屏收进一个菜单，左边多一个打开人才池那一栏的按钮。在此池中搜人是发起一次新搜索，
 * 图标和导航的「新搜索」同一个，不和名单上方按名字找人的放大镜混。
 */
export function PoolHeader({
	title,
	searchPool,
	onSettings,
	onUpload,
	onOpenNav,
}: {
	title: string;
	/** 正在看的池名，给了才有「在此池中搜人」。 */
	searchPool?: string;
	onSettings?: () => void;
	onUpload?: () => void;
	onOpenNav: () => void;
}) {
	const navigate = useNavigate();
	const menu: DropdownItem[] = [
		...(searchPool
			? [
					{
						icon: SquarePenIcon,
						key: "search",
						label: "在此池中搜人",
						onClick: () =>
							void navigate({ search: { pool: searchPool }, to: "/" }),
					},
				]
			: []),
		...(onSettings
			? [
					{
						icon: Settings2Icon,
						key: "settings",
						label: "池设置",
						onClick: onSettings,
					},
				]
			: []),
		...(onUpload
			? [
					{
						icon: UploadIcon,
						key: "upload",
						label: "上传简历",
						onClick: onUpload,
					},
				]
			: []),
	];
	return (
		<PageHeader
			leadingAction={
				<ActionIcon
					className="md:hidden"
					icon={FolderOpenIcon}
					onClick={onOpenNav}
					size="header"
					title="选择人才池"
				/>
			}
			right={
				<>
					<div className="flex items-center gap-1 max-md:hidden">
						{searchPool && (
							<ActionIcon
								icon={SquarePenIcon}
								render={<Link search={{ pool: searchPool }} to="/" />}
								size="header"
								title="在此池中搜人"
							/>
						)}
						{onSettings && (
							<ActionIcon
								icon={Settings2Icon}
								onClick={onSettings}
								size="header"
								title="池设置"
							/>
						)}
						{onUpload && (
							<Button icon={UploadIcon} onClick={onUpload} type="primary">
								上传简历
							</Button>
						)}
					</div>
					{menu.length > 0 && <PageHeaderMenu items={menu} narrowOnly />}
				</>
			}
			title={title}
		/>
	);
}
