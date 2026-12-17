import { ChevronLeftIcon, XIcon } from "lucide-react";
import {
	type ReactNode,
	use,
	useEffect,
	useEffectEvent,
	useState,
} from "react";
import { createPortal } from "react-dom";
import { ActionIcon } from "#/components/ui/action-icon";
import {
	ContentDetailContext,
	NavHeader,
	NavHeaderTitle,
	useNavDocked,
} from "#/components/ui/app-layout";
import { Drawer } from "#/components/ui/drawer";
import { Text } from "#/components/ui/text";

export const DETAIL_LABEL_WIDTH = 96;

/**
 * 桌面端挂载到工作区平铺详情槽（宽屏分栏、偏窄屏聚焦），避免多层抽屉叠压；
 * 窄屏退回常规模态抽屉，关闭时先播放滑出动画再返回路由。
 */
export function DetailDrawer({
	width = "var(--container-detail-wide)",
	embedded,
	extra,
	close,
	title,
	description,
	children,
}: {
	width?: string;
	embedded?: boolean;
	extra?: ReactNode;
	close: () => void;
	title: ReactNode;
	description?: ReactNode;
	children: ReactNode;
}) {
	const slot = use(ContentDetailContext);
	const docked = useNavDocked();
	const inline = Boolean(docked && slot?.container);
	const setActive = slot?.setActive;
	const [open, setOpen] = useState(true);
	const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
		if (event.key !== "Escape" || event.defaultPrevented || event.isComposing)
			return;
		const active = document.activeElement;
		if (
			active instanceof HTMLElement &&
			(active.tagName === "INPUT" ||
				active.tagName === "TEXTAREA" ||
				active.tagName === "SELECT" ||
				active.isContentEditable)
		)
			return;
		if (
			document.querySelector(
				'[role="dialog"],[role="alertdialog"],[role="listbox"],[role="menu"]',
			)
		)
			return;
		event.preventDefault();
		close();
	});
	useEffect(() => {
		if (!inline || !setActive) return;
		setActive(true);
		window.addEventListener("keydown", onKeyDown);
		return () => {
			setActive(false);
			window.removeEventListener("keydown", onKeyDown);
		};
	}, [inline, setActive]);

	if (inline && slot?.container) {
		return createPortal(
			embedded ? (
				<div className="flex min-h-0 flex-1 flex-col overflow-hidden">
					{children}
				</div>
			) : (
				<section
					aria-label={typeof title === "string" ? title : "详情"}
					className="flex min-h-0 flex-1 flex-col overflow-hidden bg-container"
				>
					<NavHeader
						className="border-b border-border-secondary"
						left={
							<>
								{!slot.split && (
									<ActionIcon
										aria-label="返回列表"
										icon={ChevronLeftIcon}
										onClick={close}
										size="header"
										title="返回列表"
										tooltipProps={{ hotkey: "esc" }}
									/>
								)}
								<NavHeaderTitle as="h2">{title}</NavHeaderTitle>
							</>
						}
						right={
							<>
								{extra}
								{slot.split && (
									<ActionIcon
										aria-label="关闭"
										icon={XIcon}
										onClick={close}
										size="header"
										title="关闭"
										tooltipProps={{ hotkey: "esc" }}
									/>
								)}
							</>
						}
					/>
					<div className="ui-drawer-content">
						<div className="ui-drawer-body-content">
							<div className="flex flex-col gap-6">
								{description}
								{children}
							</div>
						</div>
					</div>
				</section>
			),
			slot.container,
		);
	}

	return (
		<Drawer
			embedded={embedded}
			afterClose={close}
			extra={extra}
			onClose={() => setOpen(false)}
			open={open}
			title={title}
			width={width}
		>
			{embedded ? (
				children
			) : (
				<div className="flex flex-col gap-6">
					{description}
					{children}
				</div>
			)}
		</Drawer>
	);
}

export function DetailSection({
	title,
	children,
}: {
	title: string;
	children: ReactNode;
}) {
	return (
		<section className="flex flex-col gap-2">
			<h3>
				<Text size="sm" type="secondary" weight="medium">
					{title}
				</Text>
			</h3>
			{children}
		</section>
	);
}
