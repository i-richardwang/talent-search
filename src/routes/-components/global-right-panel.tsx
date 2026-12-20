import { useMatchRoute, useNavigate, useRouter } from "@tanstack/react-router";
import {
	ChevronRightIcon,
	CircleAlertIcon,
	ListIcon,
	LoaderCircleIcon,
	type LucideIcon,
	SearchIcon,
	UserRoundIcon,
	UsersIcon,
} from "lucide-react";
import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Alert } from "#/components/ui/alert";
import {
	ChatInput,
	ChatInputArea,
	ChatInputBar,
	ChatInputHeader,
	ChatInputSend,
} from "#/components/ui/chat-input";
import { DraggablePanel } from "#/components/ui/draggable-panel";
import {
	DrawerBackdrop,
	DrawerPopup,
	DrawerPortal,
	DrawerRoot,
	DrawerTitle,
} from "#/components/ui/drawer";
import { Icon } from "#/components/ui/icon";
import { Markdown } from "#/components/ui/markdown";
import { Tag } from "#/components/ui/tag";
import { Text } from "#/components/ui/text";
import { useViewerPermissions } from "#/components/viewer-permissions";
import { useWorkspaceContext } from "#/components/workspace-context";
import { cn } from "#/kernel/utils";
import {
	COPILOT_MESSAGE_CHARS,
	type CopilotActivity,
	type CopilotPageContext,
	type CopilotSearch,
} from "#/kernel/workspace-ops";
import { previewWorkspaceOps } from "#/surfaces/rpc/workspace-functions";
import { useCopilotSession } from "../-lib/copilot-session";
import { ASSISTANT_WIDTH } from "../-lib/nav-prefs";
import { useRecents } from "../-lib/recents";
import {
	AssistantReply,
	ChatProcess,
	Elapsed,
	StatusCell,
	UserBubble,
} from "./chat-timeline";
import { CopilotProposalCard } from "./copilot-proposal-card";
import { CopilotToolbar } from "./copilot-toolbar";
import { CopilotWelcome } from "./copilot-welcome";
import { useNavControl } from "./nav-control";
import { ThreadScrollArea } from "./thread-scroll-area";

type ContextTag = {
	key: "search" | "list" | "selection" | "person";
	sig: string;
	icon: LucideIcon;
	label: string;
};

function contextTags(context: CopilotPageContext): ContextTag[] {
	const tags: ContextTag[] = [];
	if (context.turnId) {
		tags.push({
			key: "search",
			sig: `search:${context.turnId}`,
			icon: SearchIcon,
			label: context.searchTitle
				? `当前搜索：${context.searchTitle}`
				: "当前搜索",
		});
	}
	if (context.listName) {
		tags.push({
			key: "list",
			sig: `list:${context.listId ?? context.listName}`,
			icon: ListIcon,
			label: `当前清单：${context.listName}`,
		});
	}
	if (context.selectedPeople?.length) {
		tags.push({
			key: "selection",
			sig: `selection:${context.selectedPeople.map((p) => p.personId).join(",")}`,
			icon: UsersIcon,
			label: `已选 ${context.selectedPeople.length} 人`,
		});
	}
	if (context.personName) {
		tags.push({
			key: "person",
			sig: `person:${context.personId ?? context.personName}`,
			icon: UserRoundIcon,
			label: `当前查看：${context.personName}`,
		});
	}
	return tags;
}

function filterContext(
	context: CopilotPageContext,
	dismissed: ReadonlySet<string>,
	tags: readonly ContextTag[],
): CopilotPageContext {
	if (dismissed.size === 0) return context;
	const dropped = new Set(
		tags.filter((tag) => dismissed.has(tag.sig)).map((tag) => tag.key),
	);
	if (dropped.size === 0) return context;
	const next: CopilotPageContext = { ...context };
	if (dropped.has("search")) {
		delete next.turnId;
		delete next.searchTitle;
	}
	if (dropped.has("list")) {
		delete next.listId;
		delete next.listName;
	}
	if (dropped.has("selection")) {
		delete next.selectedPeople;
	}
	if (dropped.has("person")) {
		delete next.personId;
		delete next.personName;
	}
	return next;
}

function SearchCard({
	search,
	active,
	onShow,
}: {
	search: CopilotSearch;
	active: boolean;
	onShow: (id: string) => void;
}) {
	const running = search.status === "running";
	const failed = search.status === "failed";
	const subtitle = running
		? "正在检索人才库…"
		: failed
			? "搜索未能完成，可打开重试"
			: active
				? "主画布正在查看这份名单"
				: "在主画布打开候选人名单";
	return (
		<button
			type="button"
			onClick={() => onShow(search.turnId)}
			className={cn(
				"group flex w-full items-center gap-2.5 rounded-lg border px-3 py-2.5 text-start transition-colors",
				active
					? "border-primary-border bg-primary-bg"
					: "border-border-secondary bg-container hover:border-border hover:bg-fill-quaternary",
			)}
		>
			<span
				className={cn(
					"inline-flex size-7 shrink-0 items-center justify-center rounded-md",
					failed
						? "bg-error-fill-tertiary text-error"
						: active
							? "bg-primary text-canvas"
							: "bg-fill-tertiary text-fg-secondary",
				)}
			>
				{running ? (
					<Icon icon={LoaderCircleIcon} size="small" spin />
				) : failed ? (
					<Icon icon={CircleAlertIcon} size="small" />
				) : (
					<Icon icon={SearchIcon} size="small" />
				)}
			</span>
			<div className="flex min-w-0 flex-1 flex-col gap-0.5">
				<span className="truncate font-medium text-fg text-sm">
					{search.title || "搜索结果"}
				</span>
				<span className="truncate text-fg-tertiary text-xs">{subtitle}</span>
			</div>
			{active ? (
				<span className="inline-flex shrink-0 items-center gap-1 rounded-sm bg-container px-1.5 py-0.5 text-fg-secondary text-xs">
					<span className="size-1.5 rounded-full bg-success" />
					当前查看
				</span>
			) : (
				<Icon
					className="shrink-0 text-fg-tertiary transition-transform group-hover:translate-x-0.5 group-hover:text-fg-secondary"
					icon={ChevronRightIcon}
					size="small"
				/>
			)}
		</button>
	);
}

function Reply({
	text,
	activities,
	searches,
	since,
	at,
	onShow,
}: {
	text: string;
	activities: CopilotActivity[] | null;
	searches: CopilotSearch[] | null;
	since: number;
	at?: number;
	onShow: (id: string) => void;
}) {
	const matchRoute = useMatchRoute();
	const match = matchRoute({ to: "/s/$turnId", fuzzy: true });
	const turnId = match ? match.turnId : null;
	const live = at === undefined;
	const current = activities?.findLast((a) => a.state === "running");
	return (
		<AssistantReply at={at ?? since} copyText={live ? undefined : text}>
			{activities?.length ? (
				<ChatProcess
					live={live}
					since={since}
					endedAt={at}
					count={`处理过程 · ${activities.length} 步`}
					current={current?.detail || current?.label}
				>
					{activities.map((step) => (
						<li key={step.id} className="flex items-start gap-2">
							<StatusCell
								live={live && step.state === "running"}
								failed={step.state === "failed"}
							/>
							<div className="flex min-w-0 flex-col">
								<Text size="sm" type="secondary">
									{step.label}
									{step.state === "failed" && " · 未完成"}
								</Text>
								{step.detail && (
									<Text size="xs" type="tertiary">
										{step.detail}
									</Text>
								)}
							</div>
						</li>
					))}
				</ChatProcess>
			) : (
				live &&
				!text && (
					<p role="status">
						<Text shiny type="secondary">
							正在思考…
						</Text>
						<Elapsed since={since} type="tertiary" />
					</p>
				)
			)}
			{text && <Markdown compact>{text}</Markdown>}
			{searches?.length ? (
				<div className="flex flex-col gap-1.5">
					{searches.map((search) => (
						<SearchCard
							key={search.turnId}
							active={turnId === search.turnId}
							onShow={onShow}
							search={search}
						/>
					))}
				</div>
			) : null}
		</AssistantReply>
	);
}

export function GlobalRightPanel({
	canDockAssistant: desktop,
	assistantMaxWidth,
	homeRoute = false,
	homeChat = null,
	stageSlot = null,
}: {
	canDockAssistant: boolean;
	assistantMaxWidth: number;
	homeRoute?: boolean;
	homeChat?: string | null;
	stageSlot?: HTMLDivElement | null;
}) {
	const workspace = useWorkspaceContext();
	const nav = useNavControl();
	const { abilities } = useViewerPermissions();
	const router = useRouter();
	const navigate = useNavigate();
	const { reload } = useRecents();

	const [draft, setDraft] = useState("");
	const [dismissed, setDismissed] = useState<ReadonlySet<string>>(
		() => new Set(),
	);
	const input = useRef<HTMLTextAreaElement>(null);

	const stage = Boolean(homeRoute && homeChat && stageSlot);
	const open = Boolean(workspace?.copilotOpen);
	const visible = stage || (!homeRoute && open);

	const rawContext = workspace?.context ?? { page: "other" };
	const allTags = useMemo(() => contextTags(rawContext), [rawContext]);
	const visibleTags = useMemo(
		() => allTags.filter((tag) => !dismissed.has(tag.sig)),
		[allTags, dismissed],
	);
	const effectiveContext = useMemo(
		() => filterContext(rawContext, dismissed, allTags),
		[rawContext, dismissed, allTags],
	);

	// 仅保留仍与当前页面对应的忽略项，换人或换页后自动恢复显示。
	const activeSigKey = allTags.map((t) => t.sig).join("|");
	useEffect(() => {
		const activeSigs = new Set(activeSigKey ? activeSigKey.split("|") : []);
		setDismissed((prev) => {
			if (prev.size === 0) return prev;
			let changed = false;
			const next = new Set<string>();
			for (const sig of prev) {
				if (activeSigs.has(sig)) next.add(sig);
				else changed = true;
			}
			return changed ? next : prev;
		});
	}, [activeSigKey]);

	// 刷新或通过链接直达 `/?chat=<id>` 时同步当前会话。
	useEffect(() => {
		if (!workspace || !homeRoute || !homeChat || homeChat === "new") return;
		if (workspace.activeSessionId !== homeChat)
			workspace.selectSession(homeChat);
	}, [workspace, homeRoute, homeChat]);

	function showSearch(turnId: string, first: boolean, closeOnMobile = false) {
		void reload();
		if (first) workspace?.setCopilotOpen(true);
		void navigate({ to: "/s/$turnId", params: { turnId }, search: {} });
		if (closeOnMobile && !desktop) workspace?.setCopilotOpen(false);
	}

	const session = useCopilotSession(
		effectiveContext,
		(id, first) => (first ? showSearch(id, true, false) : void reload()),
		(createdId) => {
			if (homeRoute && homeChat === "new") {
				void navigate({
					to: "/",
					search: { chat: createdId },
					replace: true,
				});
			}
		},
	);
	const { chat, pending, busy, loading, error } = session;
	const request = workspace?.request;
	const consume = useEffectEvent(() => {
		if (!request) return;
		workspace?.consumeRequest();
		if (request.kind === "ask") {
			setDraft("");
			void session.send(request.text, request.fresh);
		} else if (request.text) {
			setDraft(request.text);
		}
	});
	useEffect(() => {
		if (
			!visible ||
			!request ||
			(request.kind === "ask" && (busy || (!request.fresh && loading)))
		)
			return;
		consume();
		requestAnimationFrame(() => input.current?.focus());
	}, [request, visible, busy, loading]);

	const count = chat.messages.length;
	const latestId = visible
		? String(pending?.startedAt ?? chat.messages.at(-1)?.id ?? "")
		: "";

	if (!workspace || !nav) return null;
	if (homeRoute && !stage) return null;

	const sessions = workspace.sessions;
	const handleSelectSession = (id: string | null) => {
		setDraft("");
		if (id === null) {
			if (stage) {
				workspace.selectSession(null);
				void navigate({ to: "/", search: {} });
				return;
			}
			workspace.openSession(null);
			requestAnimationFrame(() => input.current?.focus());
			return;
		}
		const target = sessions.find((s) => s.id === id);
		if (stage) {
			if (target?.latestTurnId) {
				workspace.openSession(id);
				void navigate({
					to: "/s/$turnId",
					params: { turnId: target.latestTurnId },
					search: {},
				});
				return;
			}
			workspace.selectSession(id);
			void navigate({ to: "/", search: { chat: id } });
			return;
		}
		workspace.openSession(id);
		requestAnimationFrame(() => input.current?.focus());
	};

	const goHome = () => {
		setDraft("");
		workspace.selectSession(null);
		void navigate({ to: "/", search: {} });
	};

	const content = (
		<>
			<CopilotToolbar
				hasMessages={count > 0 || Boolean(pending)}
				onClose={stage ? undefined : () => workspace.setCopilotOpen(false)}
				onHome={stage ? goHome : undefined}
				onSelect={handleSelectSession}
				session={chat.summary}
				sessions={sessions}
				variant={stage ? "stage" : "panel"}
			/>
			<ThreadScrollArea
				latestId={latestId}
				viewing={latestId}
				phase={busy ? "running" : "settled"}
				stepCount={
					(pending?.text.length ?? 0) + (pending?.activities.length ?? 0)
				}
			>
				<div
					className={cn(
						"flex min-h-full flex-col",
						stage ? "mx-auto w-full max-w-home px-6 pb-6" : "px-4 pb-4",
					)}
				>
					{!count && !pending && !loading && !error && (
						<CopilotWelcome
							abilities={abilities}
							context={effectiveContext}
							onPick={(item) => {
								if (item.action === "send" && !busy && !loading) {
									setDraft("");
									void session.send(item.prompt);
									return;
								}
								setDraft(item.prompt);
								requestAnimationFrame(() => {
									const el = input.current;
									if (!el) return;
									el.focus();
									el.setSelectionRange(item.prompt.length, item.prompt.length);
								});
							}}
						/>
					)}
					{loading && !error && (
						<div className="py-4">
							<Text shiny size="sm" type="secondary">
								正在加载对话…
							</Text>
						</div>
					)}
					{chat.messages.map((message, i) => {
						if (message.status === "running" && pending) return null;
						const at = Date.parse(message.createdAt);
						if (message.role === "user")
							return (
								<UserBubble key={message.id} at={at} text={message.text} />
							);
						return (
							<div key={message.id} className="flex flex-col gap-2">
								<Reply
									text={message.text}
									searches={message.searches}
									activities={message.activities}
									at={at}
									since={Date.parse(
										chat.messages[i - 1]?.createdAt ?? message.createdAt,
									)}
									onShow={(id) => showSearch(id, false, true)}
								/>
								{message.proposal && (
									<CopilotProposalCard
										proposal={message.proposal}
										actions={{
											preview: (operations) =>
												previewWorkspaceOps({ data: { operations } }),
											commit: (operations) =>
												session.commit(
													message.sessionId,
													message.id,
													operations,
												),
											refresh: () => void router.invalidate(),
										}}
									/>
								)}
							</div>
						);
					})}
					{pending && (
						<Reply
							{...pending}
							since={pending.startedAt}
							onShow={(id) => showSearch(id, false, true)}
						/>
					)}
					{error && <Alert title={error} type="error" />}
				</div>
			</ThreadScrollArea>
			<form
				className={cn(
					"flex flex-none flex-col",
					stage ? "mx-auto w-full max-w-home px-6 pb-5" : "px-3 pb-3",
				)}
				onSubmit={(e) => {
					e.preventDefault();
					if (!draft.trim() || busy || loading) return;
					void session.send(draft);
					setDraft("");
				}}
			>
				<ChatInput size={stage ? "middle" : "compact"}>
					{!stage && visibleTags.length > 0 && (
						<ChatInputHeader>
							{visibleTags.map((tag) => (
								<Tag
									className="max-w-full truncate"
									closable
									icon={tag.icon}
									key={tag.sig}
									onClose={() =>
										setDismissed((prev) => new Set([...prev, tag.sig]))
									}
									size="small"
								>
									{tag.label}
								</Tag>
							))}
						</ChatInputHeader>
					)}
					<ChatInputArea
						ref={input}
						aria-label="发送给 AI 助手"
						maxLength={COPILOT_MESSAGE_CHARS}
						onChange={(e) => setDraft(e.target.value)}
						onKeyDown={(e) => {
							if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing)
								return;
							e.preventDefault();
							e.currentTarget.form?.requestSubmit();
						}}
						placeholder="描述需求，或告诉我要做的事"
						value={draft}
					/>
					<ChatInputBar
						left={
							<span className="select-none text-fg-quaternary text-xs">
								Enter 发送 · Shift+Enter 换行
							</span>
						}
						right={
							<ChatInputSend
								aria-label="发送"
								disabled={!draft.trim() || loading}
								loading={busy}
								onStop={session.stop}
							/>
						}
					/>
				</ChatInput>
			</form>
		</>
	);

	if (stage && stageSlot) {
		return createPortal(
			<section
				aria-label="AI 助手"
				className="flex h-full min-h-0 flex-1 flex-col bg-container"
			>
				{content}
			</section>,
			stageSlot,
		);
	}

	return desktop ? (
		<DraggablePanel
			aria-label="AI 助手"
			placement="right"
			className="h-full bg-container max-lg:hidden"
			classNames={{ content: "overflow-hidden" }}
			expand={open}
			onExpandChange={workspace.setCopilotOpen}
			size={Math.min(nav.prefs.assistantWidth, assistantMaxWidth)}
			defaultSize={ASSISTANT_WIDTH.default}
			minWidth={ASSISTANT_WIDTH.min}
			maxWidth={assistantMaxWidth}
			onSizeChange={(size) =>
				nav.setPrefs({ assistantWidth: Math.round(size) })
			}
			showHandleWideArea={false}
		>
			{content}
		</DraggablePanel>
	) : (
		<DrawerRoot open={open} onOpenChange={workspace.setCopilotOpen}>
			<DrawerPortal>
				<DrawerBackdrop />
				<DrawerPopup width="min(100vw, 28rem)">
					<span className="sr-only">
						<DrawerTitle>AI 助手</DrawerTitle>
					</span>
					{content}
				</DrawerPopup>
			</DrawerPortal>
		</DrawerRoot>
	);
}
