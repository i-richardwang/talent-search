import { useLoaderData, useLocation } from "@tanstack/react-router";
import {
	lazy,
	type ReactNode,
	Suspense,
	useCallback,
	useEffect,
	useEffectEvent,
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
import {
	assistantBudget,
	type NavPrefs,
	writeNavPrefs,
} from "../-lib/nav-prefs";
import { useSessionIndex } from "../-lib/session-index";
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
	homeRoute,
	homeChat,
	stageSlot,
	...budget
}: {
	width: number;
	homeRoute: boolean;
	homeChat: string | null;
	stageSlot: HTMLDivElement | null;
} & ReturnType<typeof assistantBudget>) {
	const workspace = useWorkspaceContext();
	const stageActive = Boolean(homeRoute && homeChat);
	const watching = workspace?.sessions.some(
		(s) => s.id === workspace.activeSessionId && s.running,
	);
	const loaded = useOpenedOnce(
		Boolean(stageActive || workspace?.copilotOpen || watching),
	);

	const onToggleShortcut = useEffectEvent((event: KeyboardEvent) => {
		if (!workspace || !matchesHotkey(event, "mod+j")) return;
		event.preventDefault();
		if (homeRoute) {
			const selector = stageActive
				? ".ui-app-workspace-stage textarea"
				: "#main textarea";
			document.querySelector<HTMLTextAreaElement>(selector)?.focus();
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
				!homeRoute && workspace?.copilotOpen && budget.canDockAssistant ? (
					<div
						className="hidden shrink-0 border-s border-border-secondary lg:block"
						style={{ width: Math.min(width, budget.assistantMaxWidth) }}
					/>
				) : null
			}
		>
			<LazyAssistant
				{...budget}
				homeChat={homeChat}
				homeRoute={homeRoute}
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
	const { pathname, searchStr } = useLocation();
	const homeRoute = pathname === "/";
	const homeChat = homeRoute
		? new URLSearchParams(searchStr).get("chat")?.trim() || null
		: null;
	const [shownPath, setShownPath] = useState(pathname);
	if (shownPath !== pathname) {
		setShownPath(pathname);
		setOpen(false);
		setAllRecents(false);
		setCommandOpen(false);
	}

	const { nav } = useLoaderData({ from: "__root__" });
	const { copilot, viewerId } = useViewerPermissions();
	const index = useSessionIndex(copilot ? viewerId : null);
	const [prefs, setPrefsState] = useState(nav);
	const setPrefs = useCallback(
		(patch: Partial<NavPrefs>) =>
			setPrefsState((current) => ({ ...current, ...patch })),
		[],
	);
	useEffect(() => writeNavPrefs(prefs), [prefs]);
	const stageActive = Boolean(copilot && homeRoute && homeChat);
	const panelOpen = copilot && !homeRoute && prefs.assistantOpen;
	const shell = useElementWidth();
	const shellWidth = shell.width ?? Number.POSITIVE_INFINITY;
	const budget = assistantBudget(shellWidth, docked, prefs);
	const canFitBoth = assistantBudget(shellWidth, docked, {
		...prefs,
		collapsed: false,
	}).canDockAssistant;
	const canFitSolo = assistantBudget(shellWidth, docked, {
		...prefs,
		collapsed: true,
	}).canDockAssistant;
	const toggle = useCallback(() => {
		const nextCollapsed = !prefs.collapsed;
		if (!nextCollapsed && panelOpen && docked && !canFitBoth) {
			setPrefs({ collapsed: false, assistantOpen: false });
			return;
		}
		setPrefs({ collapsed: nextCollapsed });
	}, [prefs.collapsed, panelOpen, docked, canFitBoth, setPrefs]);
	const closeDrawer = () => setOpen(false);
	const openAllRecents = () => {
		setOpen(false);
		setAllRecents(true);
	};

	useNavHotkey(toggle);
	useEffect(() => {
		if (
			docked &&
			panelOpen &&
			!prefs.collapsed &&
			!budget.canDockAssistant &&
			canFitSolo
		)
			setPrefs({ collapsed: true });
	}, [
		docked,
		panelOpen,
		prefs.collapsed,
		budget.canDockAssistant,
		canFitSolo,
		setPrefs,
	]);
	const setAssistantOpen = useCallback(
		(next: boolean) => {
			if (next) {
				setOpen(false);
				setAllRecents(false);
			}
			if (
				next &&
				!homeRoute &&
				docked &&
				!prefs.collapsed &&
				!canFitBoth &&
				canFitSolo
			) {
				setPrefs({ assistantOpen: true, collapsed: true });
				return;
			}
			setPrefs({ assistantOpen: next });
		},
		[homeRoute, docked, prefs.collapsed, canFitBoth, canFitSolo, setPrefs],
	);

	return (
		<WorkspaceContextProvider
			key={viewerId}
			index={index}
			open={panelOpen}
			onOpenChange={setAssistantOpen}
		>
			<NavControlContext
				value={{
					canDockAssistant: budget.canDockAssistant,
					docked,
					expanded: !prefs.collapsed,
					openAllRecents,
					openDrawer: () => setOpen(true),
					openCommand: () => setCommandOpen(true),
					prefs,
					setPrefs,
					toggle,
				}}
			>
				<AppLayout ref={shell.ref} navCollapsed={prefs.collapsed}>
					<div className="fixed top-2 left-2 z-escape not-focus-within:sr-only">
						<Button render={<a href="#main" />} size="small">
							跳到正文
						</Button>
					</div>
					<AppNav
						aria-label="导航"
						expand={!prefs.collapsed}
						onExpandChange={(next) => setPrefs({ collapsed: !next })}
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
									homeChat={homeChat}
									homeRoute={homeRoute}
									stageSlot={stageSlot}
									width={prefs.assistantWidth}
									{...budget}
								/>
							) : undefined
						}
						stageActive={stageActive}
						stageRef={setStageSlot}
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
