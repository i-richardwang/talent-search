import {
	useLoaderData,
	useLocation,
	useMatchRoute,
	useNavigate,
	useRouterState,
} from "@tanstack/react-router";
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
} from "#/components/ui/app-layout";
import { Button } from "#/components/ui/button";
import { matchesHotkey } from "#/components/ui/hotkey";
import { useViewerPermissions } from "#/components/viewer-permissions";
import {
	useWorkspaceContext,
	WorkspaceContextProvider,
} from "#/components/workspace-context";
import { type NavPrefs, writeNavPrefs } from "../-lib/nav-prefs";
import { useOpenedOnce } from "../-lib/use-opened-once";
import { AllRecentsDrawer } from "./all-recents";
import { GlobalCommandMenu } from "./global-command";
import { NavContent } from "./nav-content";
import {
	InDrawer,
	NavControlContext,
	useNavDocked,
	useNavHotkey,
} from "./nav-control";

const LazyAssistant = lazy(() =>
	import("./global-right-panel").then((m) => ({ default: m.GlobalRightPanel })),
);

function CopilotSlot({ width }: { width: number }) {
	const workspace = useWorkspaceContext();
	const loaded = useOpenedOnce(Boolean(workspace?.copilotOpen));

	const onToggleShortcut = useEffectEvent((event: KeyboardEvent) => {
		if (!workspace || !matchesHotkey(event, "mod+j")) return;
		event.preventDefault();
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
				workspace?.copilotOpen ? (
					<div
						className="hidden shrink-0 border-s border-border-secondary lg:block"
						style={{ width }}
					/>
				) : null
			}
		>
			<LazyAssistant />
		</Suspense>
	);
}

export function AppShell({ children }: { children: ReactNode }) {
	const [open, setOpen] = useState(false);
	const [allRecents, setAllRecents] = useState(false);
	const [commandOpen, setCommandOpen] = useState(false);
	const docked = useNavDocked();
	const { pathname } = useLocation();
	const [shownPath, setShownPath] = useState(pathname);
	if (shownPath !== pathname) {
		setShownPath(pathname);
		setOpen(false);
		setAllRecents(false);
		setCommandOpen(false);
	}

	const { nav } = useLoaderData({ from: "__root__" });
	const { copilot, viewerId } = useViewerPermissions();
	const [prefs, setPrefsState] = useState(nav);
	const setPrefs = useCallback(
		(patch: Partial<NavPrefs>) =>
			setPrefsState((current) => ({ ...current, ...patch })),
		[],
	);
	useEffect(() => writeNavPrefs(prefs), [prefs]);
	const toggle = useCallback(
		() => setPrefs({ collapsed: !prefs.collapsed }),
		[prefs.collapsed, setPrefs],
	);
	const closeDrawer = () => setOpen(false);
	const openAllRecents = () => {
		setOpen(false);
		setAllRecents(true);
	};

	useNavHotkey(toggle);
	const match = useMatchRoute();
	const detail = match({ to: "/s/$turnId/p/$personId" });
	const turnId = detail ? detail.turnId : undefined;
	const drawer = useRouterState({
		select: (state) => {
			const id = state.matches.at(-1)?.routeId;
			return (
				id === "/terms/$word" ||
				id === "/audit/$eventId" ||
				id === "/tasks/$runId" ||
				id === "/data/$personId" ||
				id === "/candidates/$personId" ||
				id === "/lists/$listId/$personId" ||
				id === "/follow-ups/$personId"
			);
		},
	});

	const navigate = useNavigate();
	const setAssistantOpen = useCallback(
		(next: boolean) => {
			if (next && turnId)
				void navigate({
					to: "/s/$turnId",
					params: { turnId },
					search: true,
					replace: true,
				});
			if (next) {
				setOpen(false);
				setAllRecents(false);
			}
			setPrefs({ assistantOpen: next });
		},
		[turnId, navigate, setPrefs],
	);

	return (
		<WorkspaceContextProvider
			key={viewerId}
			open={copilot && prefs.assistantOpen && !detail && !drawer}
			onOpenChange={setAssistantOpen}
		>
			<NavControlContext
				value={{
					expanded: !prefs.collapsed,
					openAllRecents,
					openDrawer: () => setOpen(true),
					openCommand: () => setCommandOpen(true),
					prefs,
					setPrefs,
					toggle,
				}}
			>
				<AppLayout navCollapsed={prefs.collapsed}>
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
					<AppContent>
						<div className="flex min-h-0 flex-1">
							<div className="flex min-w-0 flex-1 flex-col">{children}</div>
							{copilot && <CopilotSlot width={prefs.assistantWidth} />}
						</div>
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
