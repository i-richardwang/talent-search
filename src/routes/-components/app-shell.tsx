import {
	useLoaderData,
	useLocation,
	useRouter,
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
import { useSessionIndex } from "../-lib/session-index";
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

const OVERLAY_ROUTES = new Set<string>([
	"/s/$turnId/p/$personId",
	"/terms/$word",
	"/audit/$eventId",
	"/tasks/$runId",
	"/data/$personId",
	"/candidates/$personId",
	"/lists/$listId/$personId",
	"/follow-ups/$personId",
]);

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
	const index = useSessionIndex(copilot ? viewerId : null);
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
	const overlayParent = useRouterState({
		select: (state) => {
			const top = state.matches.at(-1);
			if (!top || !OVERLAY_ROUTES.has(top.routeId)) return null;
			const parent = state.matches.at(-2)?.pathname ?? "/";
			return `${parent}${state.location.searchStr}`;
		},
	});

	const router = useRouter();
	const setAssistantOpen = useCallback(
		(next: boolean) => {
			if (next && overlayParent)
				void router.navigate({ href: overlayParent, replace: true });
			if (next) {
				setOpen(false);
				setAllRecents(false);
			}
			setPrefs({ assistantOpen: next });
		},
		[overlayParent, router, setPrefs],
	);

	return (
		<WorkspaceContextProvider
			key={viewerId}
			index={index}
			open={copilot && prefs.assistantOpen && !overlayParent}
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
