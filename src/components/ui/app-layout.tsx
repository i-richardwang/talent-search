import { ChevronDownIcon, ChevronLeftIcon, XIcon } from "lucide-react";
import {
	type ComponentProps,
	createContext,
	type ReactNode,
	use,
	useLayoutEffect,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import { cn } from "#/kernel/utils";
import { ActionIcon } from "./action-icon";
import { DraggablePanel } from "./draggable-panel";
import {
	DrawerBackdrop,
	DrawerPopup,
	DrawerPortal,
	DrawerRoot,
	DrawerTitle,
} from "./drawer";
import { Icon } from "./icon";

/** 对应 Tailwind lg 断点：宽屏常驻导航，窄屏收入抽屉。 */
export const DOCKED_NAV = "(width >= 64rem)";

const subscribeDocked = (onChange: () => void) => {
	const list = matchMedia(DOCKED_NAV);
	list.addEventListener("change", onChange);
	return () => list.removeEventListener("change", onChange);
};

export function useNavDocked() {
	return useSyncExternalStore(
		subscribeDocked,
		() => matchMedia(DOCKED_NAV).matches,
		() => false,
	);
}

export function useElementWidth() {
	const ref = useRef<HTMLDivElement>(null);
	const [width, setWidth] = useState<number | null>(null);
	useLayoutEffect(() => {
		const element = ref.current;
		if (!element) return;
		if (element.clientWidth) setWidth(element.clientWidth);
		const observer = new ResizeObserver(([entry]) => {
			if (entry) setWidth(entry.contentRect.width);
		});
		observer.observe(element);
		return () => observer.disconnect();
	}, []);
	return { ref, width };
}

/** 工作区宽过它就把列表与详情并排，不够就让详情占满；app-layout.css 的容器查询是同一个值。 */
export const WORKSPACE_SPLIT_MIN = 880;
/** 并排时列表至少留这么宽。 */
const WORKSPACE_LIST_MIN = 420;

const WorkspaceWidth = createContext<number | null>(null);

/** 此刻是不是并排；服务端与首次测量前按并排算。只给行为用，摆放由样式决定。 */
export function useWorkspaceSplit() {
	const width = use(WorkspaceWidth);
	return width === null || width >= WORKSPACE_SPLIT_MIN;
}

const NavDrawerAnchor = createContext<HTMLElement | null>(null);

/** 导航栏宽度（px），默认值与 --container-nav 保持一致。 */
export const NAV_WIDTH = { default: 252, max: 360, min: 228 } as const;

export function AppLayout({
	navCollapsed = false,
	className,
	...props
}: ComponentProps<"div"> & { navCollapsed?: boolean }) {
	return (
		<div
			className={cn("ui-app-layout", className)}
			data-nav-collapsed={navCollapsed || undefined}
			{...props}
		/>
	);
}

export function AppNav({
	width,
	onWidthChange,
	expand = true,
	onExpandChange,
	className,
	children,
	...props
}: ComponentProps<"nav"> & {
	width?: number;
	onWidthChange?: (width: number) => void;
	expand?: boolean;
	onExpandChange?: (expand: boolean) => void;
}) {
	const [anchor, setAnchor] = useState<HTMLElement | null>(null);
	return (
		<>
			<DraggablePanel
				as="div"
				className="ui-app-nav"
				classNames={{ content: "ui-app-nav-content" }}
				defaultSize={NAV_WIDTH.default}
				expand={expand}
				maxWidth={NAV_WIDTH.max}
				minWidth={NAV_WIDTH.min}
				onExpandChange={onExpandChange}
				onSizeChange={onWidthChange}
				placement="left"
				showBorder={false}
				size={width}
			>
				<nav className={cn("ui-app-nav-inner", className)} {...props}>
					<NavDrawerAnchor value={anchor}>{children}</NavDrawerAnchor>
				</nav>
			</DraggablePanel>
			<div className="ui-app-nav-drawer-anchor" ref={setAnchor} />
		</>
	);
}

export function AppNavHeader({
	children,
	toggle,
	actions,
}: {
	children?: ReactNode;
	toggle?: ReactNode;
	actions?: ReactNode;
}) {
	return (
		<div className="ui-app-nav-header">
			{children}
			{(toggle || actions) && (
				<div className="ui-app-nav-header-actions">
					{toggle && <div className="ui-app-nav-toggle">{toggle}</div>}
					{actions}
				</div>
			)}
		</div>
	);
}

export function AppNavIdentity({
	avatar,
	name,
	className,
	...props
}: Omit<ComponentProps<"button">, "children"> & {
	avatar: ReactNode;
	name: string;
}) {
	return (
		<button
			className={cn("ui-app-nav-identity", className)}
			type="button"
			{...props}
		>
			{avatar}
			<span className="ui-app-nav-identity-name">{name}</span>
			<Icon
				className="ui-app-nav-identity-arrow"
				icon={ChevronDownIcon}
				size="small"
			/>
		</button>
	);
}

// 供 native-button.ts 识别为原生 <button> 触发器。
AppNavIdentity.displayName = "AppNavIdentity";

export function AppNavDrawer({
	open,
	onClose,
	title,
	label,
	anchored = false,
	children,
}: {
	open: boolean;
	onClose: () => void;
	title?: string;
	label?: string;
	anchored?: boolean;
	children: ReactNode;
}) {
	const anchor = use(NavDrawerAnchor);
	const contained = anchored && anchor !== null;
	return (
		<DrawerRoot
			modal={!contained}
			onOpenChange={(next, details) => {
				if (next || (contained && details.reason === "outside-press")) return;
				onClose();
			}}
			open={open}
		>
			<DrawerPortal container={contained ? anchor : undefined}>
				{!contained && <DrawerBackdrop />}
				<DrawerPopup
					contained={contained}
					panelClassName="ui-app-nav-drawer"
					placement="left"
					width="var(--container-nav)"
				>
					{title ? (
						<div className="ui-app-nav-drawer-header">
							<DrawerTitle>
								<span className="ui-app-nav-drawer-title">{title}</span>
							</DrawerTitle>
							<div className="ui-app-nav-header-actions">
								<AppNavDrawerClose onClose={onClose} />
							</div>
						</div>
					) : (
						<span className="sr-only">
							<DrawerTitle>{label}</DrawerTitle>
						</span>
					)}
					<div className="ui-app-nav-drawer-body">{children}</div>
				</DrawerPopup>
			</DrawerPortal>
		</DrawerRoot>
	);
}

export function AppNavDrawerClose({ onClose }: { onClose: () => void }) {
	return (
		<ActionIcon
			aria-label="关闭"
			className="ui-app-nav-drawer-close"
			icon={XIcon}
			onClick={onClose}
			size="header"
		/>
	);
}

export function AppContent({
	children,
	right,
	stageActive = false,
	stageRef,
}: {
	children: ReactNode;
	right?: ReactNode;
	/** 舞台盖住页面内容时为 true；页面保持挂载，只是不显示。 */
	stageActive?: boolean;
	/** 舞台容器，供外部把内容投进来。 */
	stageRef?: (node: HTMLDivElement | null) => void;
}) {
	const workspace = useElementWidth();
	return (
		<div className="ui-app-content">
			<div className="ui-app-content-card">
				<div
					className="ui-app-workspace"
					data-stage-active={stageActive || undefined}
					ref={workspace.ref}
				>
					<WorkspaceWidth value={workspace.width}>{children}</WorkspaceWidth>
					{stageRef && (
						<div className="ui-app-workspace-stage" ref={stageRef} />
					)}
				</div>
				{right}
			</div>
		</div>
	);
}

interface PaneSize {
	width: number;
	min: number;
	max: number;
	fallback: number;
	onChange: (width: number) => void;
}

/**
 * 全站唯一的「列表 + 详情」分栏。工作区够宽时并排，不够时详情占满、列表隐藏但保持挂载。
 * 摆放全由容器查询决定：服务端直出就是最终的样子，跨过断点也不重新挂载详情。
 */
export function WorkspaceSplit({
	children,
	detail,
	aside,
	label,
	size,
}: {
	children: ReactNode;
	/** 打开的详情；没有时为 null。 */
	detail: ReactNode;
	/** 没有打开详情时占着侧栏的内容，只在并排时出现。 */
	aside?: ReactNode;
	label?: string;
	/** 给了就能拖动调宽，不给按工作区的比例。 */
	size?: PaneSize;
}) {
	const workspace = use(WorkspaceWidth);
	const pane = detail || aside;
	const props = {
		"aria-label": label,
		className: "ui-app-workspace-detail",
		"data-aside": detail ? undefined : true,
	};
	return (
		<div className="ui-app-split" data-detail={detail ? true : undefined}>
			<div className="ui-app-workspace-main">{children}</div>
			{pane &&
				(size ? (
					<DraggablePanel
						{...props}
						classNames={{ content: "ui-app-workspace-pane" }}
						defaultSize={size.fallback}
						maxWidth={
							workspace === null
								? size.max
								: Math.max(
										size.min,
										Math.min(size.max, workspace - WORKSPACE_LIST_MIN),
									)
						}
						minWidth={size.min}
						onSizeChange={size.onChange}
						showHandleWideArea={false}
						size={size.width}
					>
						{pane}
					</DraggablePanel>
				) : (
					<aside {...props} data-fluid>
						{pane}
					</aside>
				))}
		</div>
	);
}

/** 离开详情的按钮：并排时在右边关闭，占满时在左边返回列表，两个都画、由样式留一个。 */
export function DetailBack({
	title,
	...props
}: Omit<ComponentProps<typeof ActionIcon>, "icon" | "size"> & {
	title: string;
}) {
	return (
		<ActionIcon
			aria-label={title}
			className="ui-app-detail-back"
			icon={ChevronLeftIcon}
			size="header"
			title={title}
			tooltipProps={{ hotkey: "esc" }}
			{...props}
		/>
	);
}

export function DetailClose(
	props: Omit<ComponentProps<typeof ActionIcon>, "icon" | "size" | "title">,
) {
	return (
		<ActionIcon
			aria-label="关闭"
			className="ui-app-detail-close"
			icon={XIcon}
			size="header"
			title="关闭"
			tooltipProps={{ hotkey: "esc" }}
			{...props}
		/>
	);
}

export function AppHome({
	dashboard = false,
	header,
	title,
	input,
	children,
}: {
	dashboard?: boolean;
	header: ReactNode;
	title: ReactNode;
	input: ReactNode;
	children?: ReactNode;
}) {
	return (
		<div className="ui-app-home" data-dashboard={dashboard || undefined}>
			<div className="ui-app-home-header">{header}</div>
			<main className="ui-app-home-scroll" id="main" tabIndex={-1}>
				<div className="ui-app-home-column">
					<h1 className="ui-app-home-title">{title}</h1>
					{input}
					{children}
				</div>
			</main>
		</div>
	);
}

export function NavHeader({
	left,
	right,
	children,
	className,
	...props
}: Omit<ComponentProps<"header">, "children"> & {
	left?: ReactNode;
	right?: ReactNode;
	children?: ReactNode;
}) {
	return (
		<header className={cn("ui-nav-header", className)} {...props}>
			<div className="ui-nav-header-left">{left}</div>
			{children && <div className="ui-nav-header-center">{children}</div>}
			{right && <div className="ui-nav-header-right">{right}</div>}
		</header>
	);
}

export function NavHeaderTitle({
	as: Heading = "h1",
	className,
	...props
}: ComponentProps<"h1"> & { as?: "h1" | "h2" }) {
	return (
		<Heading className={cn("ui-nav-header-title", className)} {...props} />
	);
}
