import { useLoaderData, useLocation } from "@tanstack/react-router";
import {
	lazy,
	type ReactNode,
	Suspense,
	useCallback,
	useEffect,
	useEffectEvent,
	useMemo,
	useState,
} from "react";
import {
	AppContent,
	AppLayout,
	AppNav,
	AppNavDrawer,
	useElementWidth,
	useNavDocked,
} from "#/components/ui/app-layout";
import { Button } from "#/components/ui/button";
import { matchesHotkey } from "#/components/ui/hotkey";
import { useViewerPermissions } from "#/components/viewer-permissions";
import {
	useWorkspaceContext,
	WorkspaceContextProvider,
} from "#/components/workspace-context";
import { useHistory } from "../-lib/history";
import { useHomeChat } from "../-lib/home-chat";
import {
	type NavPrefs,
	navToggled,
	shellLayout,
	writeNavPrefs,
} from "../-lib/nav-prefs";
import { useTabId } from "../-lib/stored";
import { useOpenedOnce } from "../-lib/use-opened-once";
import { AllRecentsDrawer } from "./all-recents";
import { GlobalCommandMenu } from "./global-command";
import { NavContent } from "./nav-content";
import { InDrawer, NavControlContext, useNavHotkey } from "./nav-control";

const LazyAssistant = lazy(() =>
	import("./global-right-panel").then((m) => ({ default: m.GlobalRightPanel })),
);

function CopilotSlot({
	width,
	home,
	homeChat,
	stageSlot,
	...budget
}: {
	width: number;
	home: boolean;
	homeChat: string | null;
	stageSlot: HTMLDivElement | null;
} & Omit<ReturnType<typeof shellLayout>, "navCollapsed">) {
	const workspace = useWorkspaceContext();
	const { page } = useHistory();
	const watching = page?.rows.some(
		(record) =>
			record.kind === "session" &&
			record.running &&
			record.sessionId === workspace?.activeSessionId,
	);
	const loaded = useOpenedOnce(
		Boolean(homeChat || workspace?.copilotOpen || watching),
	);

	const onToggleShortcut = useEffectEvent((event: KeyboardEvent) => {
		if (!workspace || !matchesHotkey(event, "mod+j")) return;
		event.preventDefault();
		// 首页没有可开合的侧栏：快捷键落到眼前那个输入框上。
		if (home) {
			document
				.querySelector<HTMLTextAreaElement>(
					homeChat ? ".ui-app-workspace-stage textarea" : "#main textarea",
				)
				?.focus();
			return;
		}
		workspace.setCopilotOpen(!workspace.copilotOpen);
	});
	useEffect(() => {
		window.addEventListener("keydown", onToggleShortcut);
		return () => window.removeEventListener("keydown", onToggleShortcut);
	}, []);

	if (!loaded) return null;
	return (
		<Suspense
			fallback={
				workspace?.copilotOpen && budget.canDockAssistant ? (
					<div
						className="hidden shrink-0 border-s border-border-secondary lg:block"
						style={{ width: Math.min(width, budget.assistantMaxWidth) }}
					/>
				) : null
			}
		>
			<LazyAssistant
				{...budget}
				home={home}
				homeChat={homeChat}
				stageSlot={stageSlot}
			/>
		</Suspense>
	);
}

export function AppShell({ children }: { children: ReactNode }) {
	const [open, setOpen] = useState(false);
	const [allRecents, setAllRecents] = useState(false);
	const [commandOpen, setCommandOpen] = useState(false);
	const [stageSlot, setStageSlot] = useState<HTMLDivElement | null>(null);
	const docked = useNavDocked();
	const { pathname } = useLocation();
	const home = pathname === "/";
	const homeChat = useHomeChat();
	const [shownPath, setShownPath] = useState(pathname);
	if (shownPath !== pathname) {
		setShownPath(pathname);
		setOpen(false);
		setAllRecents(false);
		setCommandOpen(false);
	}

	const { nav } = useLoaderData({ from: "__root__" });
	const { copilot, viewerId } = useViewerPermissions();
	const [activeSessionId, selectSession] = useTabId(`copilot:${viewerId}`);
	const session = useMemo(
		() => ({ activeSessionId, selectSession }),
		[activeSessionId, selectSession],
	);
	const [prefs, setPrefsState] = useState(nav);
	const setPrefs = useCallback(
		(patch: Partial<NavPrefs>) =>
			setPrefsState((current) => ({ ...current, ...patch })),
		[],
	);
	useEffect(() => writeNavPrefs(prefs), [prefs]);
	const shell = useElementWidth();
	const shellWidth = shell.width ?? Number.POSITIVE_INFINITY;
	// 首页只有中间那一个输入框：侧栏在首页不出现，记住的开合留给其他页面。
	const assistantOpen = copilot && !home && prefs.assistantOpen;
	const shape = { ...prefs, assistantOpen };
	const { navCollapsed, ...budget } = shellLayout(shellWidth, docked, shape);
	const setNavExpanded = (expand: boolean) =>
		setPrefs(navToggled(expand, shellWidth, docked, shape));
	const toggle = () => setNavExpanded(navCollapsed);
	const closeDrawer = () => setOpen(false);
	const openAllRecents = () => {
		setOpen(false);
		setAllRecents(true);
	};
	useNavHotkey(toggle);
	const setAssistantOpen = useCallback(
		(next: boolean) => {
			if (next) {
				setOpen(false);
				setAllRecents(false);
			}
			setPrefs({ assistantOpen: next });
		},
		[setPrefs],
	);

	return (
		<WorkspaceContextProvider
			key={viewerId}
			session={session}
			open={assistantOpen}
			onOpenChange={setAssistantOpen}
		>
			<NavControlContext
				value={{
					canDockAssistant: budget.canDockAssistant,
					docked,
					expanded: !navCollapsed,
					openAllRecents,
					openDrawer: () => setOpen(true),
					openCommand: () => setCommandOpen(true),
					prefs,
					setPrefs,
					toggle,
				}}
			>
				<AppLayout ref={shell.ref} navCollapsed={navCollapsed}>
					<div className="fixed top-2 left-2 z-escape not-focus-within:sr-only">
						<Button render={<a href="#main" />} size="small">
							跳到正文
						</Button>
					</div>
					<AppNav
						aria-label="导航"
						expand={!navCollapsed}
						onExpandChange={setNavExpanded}
						onWidthChange={(width) => setPrefs({ width: Math.round(width) })}
						width={prefs.width}
					>
						<NavContent />
						<AllRecentsDrawer
							anchored={docked}
							onClose={() => setAllRecents(false)}
							open={allRecents}
						/>
					</AppNav>
					<AppContent
						right={
							copilot ? (
								<CopilotSlot
									home={home}
									homeChat={homeChat}
									stageSlot={stageSlot}
									width={prefs.assistantWidth}
									{...budget}
								/>
							) : undefined
						}
						stageActive={Boolean(copilot && homeChat)}
						stageRef={copilot ? setStageSlot : undefined}
					>
						{children}
					</AppContent>
				</AppLayout>
				<AppNavDrawer label="导航" onClose={closeDrawer} open={open}>
					<nav aria-label="导航" className="flex h-full flex-col">
						<InDrawer value={closeDrawer}>
							<NavContent />
						</InDrawer>
					</nav>
				</AppNavDrawer>
				<GlobalCommandMenu onOpenChange={setCommandOpen} open={commandOpen} />
			</NavControlContext>
		</WorkspaceContextProvider>
	);
}
