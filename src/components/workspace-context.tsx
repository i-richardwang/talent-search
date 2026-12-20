import {
	createContext,
	type ReactNode,
	use,
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import {
	COPILOT_SELECTED_MAX,
	type CopilotPageContext,
	type CopilotSessionSummary,
} from "#/kernel/workspace-ops";

type Layer = "page" | "selection" | "overlay";
type Patch = Partial<CopilotPageContext>;

type CopilotRequest =
	| { kind: "ask"; text: string; fresh?: boolean; surface?: "panel" | "stage" }
	| { kind: "focus"; text?: string };
interface SessionIndex {
	activeSessionId: string | null;
	selectSession: (id: string | null) => void;
	sessions: CopilotSessionSummary[];
	sessionsVersion: number;
	invalidateSessions: (broadcast?: boolean) => void;
}
interface WorkspaceContextValue extends SessionIndex {
	openSession: (id: string | null) => void;
	request: CopilotRequest | null;
	requestCopilot: (request: CopilotRequest) => void;
	consumeRequest: () => void;
	context: CopilotPageContext;
	publish: (layer: Layer, patch: Patch | null) => void;
	copilotOpen: boolean;
	setCopilotOpen: (open: boolean) => void;
}

const WorkspaceContext = createContext<WorkspaceContextValue | null>(null);

/**
 * 页面层由各路由发布（当前清单、视图），选人层由表格勾选叠加（已选的人），
 * 浮层由人员抽屉叠加（当前查看的人）；各层卸载自动撤回，互不覆盖。
 */
export function WorkspaceContextProvider({
	children,
	open,
	onOpenChange,
	index,
}: {
	open?: boolean;
	index?: SessionIndex;
	onOpenChange?: (open: boolean) => void;
	children: ReactNode;
}) {
	const [layers, setLayers] = useState<Record<Layer, Patch | null>>({
		page: null,
		selection: null,
		overlay: null,
	});
	const [localOpen, setLocalOpen] = useState(false);
	const copilotOpen = open ?? localOpen;
	const setCopilotOpen = onOpenChange ?? setLocalOpen;
	const [localId, setLocalId] = useState<string | null>(null);
	const selectSession = index?.selectSession ?? setLocalId;
	const openSession = useCallback(
		(id: string | null) => {
			selectSession(id);
			setCopilotOpen(true);
		},
		[selectSession, setCopilotOpen],
	);
	const [request, setRequest] = useState<CopilotRequest | null>(null);
	const requestCopilot = useCallback(
		(next: CopilotRequest) => {
			if (next.kind === "ask" && next.fresh) selectSession(null);
			setRequest(next);
			if (!(next.kind === "ask" && next.surface === "stage"))
				setCopilotOpen(true);
		},
		[setCopilotOpen, selectSession],
	);
	const consumeRequest = useCallback(() => setRequest(null), []);
	// 必须保持引用稳定，否则子组件发布时改变 layers 会反过来触发所有订阅方反复重跑 effect。
	const publish = useCallback(
		(layer: Layer, patch: Patch | null) =>
			setLayers((current) => ({ ...current, [layer]: patch })),
		[],
	);
	const value = useMemo<WorkspaceContextValue>(() => {
		const { page, selection, overlay } = layers;
		return {
			activeSessionId: localId,
			selectSession,
			sessions: [],
			sessionsVersion: 0,
			invalidateSessions: () => {},
			...index,
			openSession,
			context: {
				...page,
				...selection,
				...overlay,
				page: page?.page ?? (overlay?.personId ? "person" : "other"),
			},
			publish,
			request,
			requestCopilot,
			consumeRequest,
			copilotOpen,
			setCopilotOpen,
		};
	}, [
		layers,
		index,
		localId,
		selectSession,
		openSession,
		copilotOpen,
		publish,
		setCopilotOpen,
		request,
		requestCopilot,
		consumeRequest,
	]);
	return <WorkspaceContext value={value}>{children}</WorkspaceContext>;
}

export function useWorkspaceContext() {
	return use(WorkspaceContext);
}

/** 挂载期间发布一层页面信息，卸载时撤回；按内容值比较，避免对象字面量每次渲染都重新发布。 */
export function usePublishWorkspaceContext(
	patch: Patch | null,
	layer: Layer = "page",
) {
	const publish = use(WorkspaceContext)?.publish;
	const latest = useRef(patch);
	latest.current = patch;
	const key = patch ? JSON.stringify(patch) : null;
	useEffect(() => {
		if (!publish || key === null) return;
		publish(layer, latest.current);
		return () => publish(layer, null);
	}, [publish, layer, key]);
}

/** 把表格或结果页勾选的人员发布到选人层，并统一裁到上限。 */
export function usePublishSelection(
	people: readonly { personId: string; name: string }[],
) {
	usePublishWorkspaceContext(
		people.length
			? {
					selectedPeople: people
						.slice(0, COPILOT_SELECTED_MAX)
						.map(({ personId, name }) => ({ personId, name })),
				}
			: null,
		"selection",
	);
}
