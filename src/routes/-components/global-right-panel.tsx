import {
	Link,
	useMatchRoute,
	useNavigate,
	useRouter,
} from "@tanstack/react-router";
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
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Alert } from "#/components/ui/alert";
import { Block, BlockLink } from "#/components/ui/block";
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
import { Hotkey } from "#/components/ui/hotkey";
import { Icon } from "#/components/ui/icon";
import { Markdown } from "#/components/ui/markdown";
import { Tag } from "#/components/ui/tag";
import { Text } from "#/components/ui/text";
import { useViewerPermissions } from "#/components/viewer-permissions";
import { useWorkspaceContext } from "#/components/workspace-context";
import type { RecentSession } from "#/kernel/history";
import { cn } from "#/kernel/utils";
import {
	COPILOT_MESSAGE_CHARS,
	type CopilotActivity,
	type CopilotPageContext,
	type CopilotRef,
	type CopilotSearch,
} from "#/kernel/workspace-ops";
import {
	findCopilotCandidates,
	previewWorkspaceOps,
} from "#/surfaces/rpc/workspace-functions";
import { useCopilotSession } from "../-lib/copilot-session";
import { useOpenSession } from "../-lib/home-chat";
import { ASSISTANT_WIDTH } from "../-lib/nav-prefs";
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
	/** 同一页上的同一个对象才算同一条：换了人、换了清单就是新的一条。 */
	key: string;
	icon: LucideIcon;
	label: string;
	without: (context: CopilotPageContext) => CopilotPageContext;
};

function contextTags(context: CopilotPageContext): ContextTag[] {
	const tags: ContextTag[] = [];
	if (context.turnId)
		tags.push({
			key: `search:${context.turnId}`,
			icon: SearchIcon,
			label: context.searchTitle
				? `当前搜索：${context.searchTitle}`
				: "当前搜索",
			without: ({ turnId: _, searchTitle: __, ...rest }) => rest,
		});
	if (context.listName)
		tags.push({
			key: `list:${context.listId ?? context.listName}`,
			icon: ListIcon,
			label: `当前清单：${context.listName}`,
			without: ({ listId: _, listName: __, ...rest }) => rest,
		});
	if (context.selectedPeople?.length)
		tags.push({
			key: `selection:${context.selectedPeople.map((p) => p.personId).join(",")}`,
			icon: UsersIcon,
			label: `已选 ${context.selectedPeople.length} 人`,
			without: ({ selectedPeople: _, ...rest }) => rest,
		});
	if (context.personName)
		tags.push({
			key: `person:${context.personId ?? context.personName}`,
			icon: UserRoundIcon,
			label: `当前查看：${context.personName}`,
			without: ({ personId: _, personName: __, ...rest }) => rest,
		});
	return tags;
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
	return (
		<Block
			align="center"
			clickable
			gap={10}
			horizontal
			paddingBlock={10}
			paddingInline={12}
			selected={active}
			variant="outlined"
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
				<Icon
					icon={
						running ? LoaderCircleIcon : failed ? CircleAlertIcon : SearchIcon
					}
					size="small"
					spin={running}
				/>
			</span>
			<div className="flex min-w-0 flex-1 flex-col">
				<BlockLink
					className="truncate text-start font-medium text-fg text-sm"
					render={
						<button type="button" onClick={() => onShow(search.turnId)} />
					}
				>
					{search.title || "搜索结果"}
				</BlockLink>
				{(running || failed) && (
					<Text ellipsis size="xs" type="tertiary">
						{running ? "正在搜索…" : "没有完成，打开可以重试"}
					</Text>
				)}
			</div>
			{active ? (
				<Tag color="success" size="small">
					当前查看
				</Tag>
			) : (
				<Icon
					className="shrink-0 text-fg-tertiary"
					icon={ChevronRightIcon}
					size="small"
				/>
			)}
		</Block>
	);
}

function Reply({
	text,
	refs,
	activities,
	searches,
	since,
	at,
	onShow,
}: {
	text: string;
	refs?: CopilotRef[];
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
			{text && (
				<Markdown
					compact
					links={false}
					spans={refs?.map(({ start, end, personId }) => ({
						start,
						end,
						node: (
							<Link
								key={start}
								to="/p/$personId"
								params={{ personId }}
								preload={false}
							>
								{text.slice(start, end)}
							</Link>
						),
					}))}
				>
					{text}
				</Markdown>
			)}
			{searches?.length ? (
				<div className="flex flex-col gap-1.5">
					{searches.map((search) => (
						<SearchCard
							active={turnId === search.turnId}
							key={search.turnId}
							onShow={onShow}
							search={search}
						/>
					))}
				</div>
			) : null}
		</AssistantReply>
	);
}

/**
 * 全站只有这一个助手：对话和正在读的回复都在这里，换页不重建。
 * 首页不停靠侧栏——在首页聊天时整块投到工作区中间的舞台上，离开首页回到右侧。
 */
export function GlobalRightPanel({
	canDockAssistant: desktop,
	assistantMaxWidth,
	home = false,
	homeChat = null,
	stageSlot = null,
}: {
	canDockAssistant: boolean;
	assistantMaxWidth: number;
	home?: boolean;
	/** 首页地址里的对话：对话编号，或还没建好时的 new。 */
	homeChat?: string | null;
	stageSlot?: HTMLDivElement | null;
}) {
	const workspace = useWorkspaceContext();
	const nav = useNavControl();
	const { abilities } = useViewerPermissions();
	const router = useRouter();
	const navigate = useNavigate();
	const openSession = useOpenSession();

	const [draft, setDraft] = useState("");
	const [dismissed, setDismissed] = useState<ReadonlySet<string>>(new Set());
	const input = useRef<HTMLTextAreaElement>(null);

	const stage = Boolean(home && homeChat && stageSlot);
	const open = Boolean(workspace?.copilotOpen);
	const visible = stage || (!home && open);
	const page = workspace?.context ?? { page: "other" };
	const tags = contextTags(page);
	const shownTags = tags.filter((tag) => !dismissed.has(tag.key));
	// 用户划掉的那几条不随这句话发给助手。
	const context = tags
		.filter((tag) => dismissed.has(tag.key))
		.reduce((kept, tag) => tag.without(kept), page);
	// 划掉只对眼前这个对象有效：离开它（换人、换页、改了勾选）就忘掉，回来时照常带上。
	const tagKeys = tags.map((tag) => tag.key).join("\n");
	useEffect(() => {
		const present = new Set(tagKeys.split("\n"));
		setDismissed((prev) => {
			const kept = [...prev].filter((key) => present.has(key));
			return kept.length === prev.size ? prev : new Set(kept);
		});
	}, [tagKeys]);

	// 刷新或从链接直接进到首页的某段对话时，把它设为正在看的对话。只跟地址走：
	// 「新对话」先清掉当前对话、地址随后才变，按当前对话比较会把刚清掉的又选回来。
	const adopt = useEffectEvent((id: string) => {
		if (workspace?.activeSessionId !== id) workspace?.selectSession(id);
	});
	useEffect(() => {
		if (homeChat && homeChat !== "new") adopt(homeChat);
	}, [homeChat]);

	const openSearch = (turnId: string) =>
		void navigate({ to: "/s/$turnId", params: { turnId }, search: {} });
	function showSearch(turnId: string) {
		openSearch(turnId);
		if (!desktop) workspace?.setCopilotOpen(false);
	}
	const session = useCopilotSession(
		context,
		(turnId) => {
			// 助手收起来时用户在做别的事，新搜索只进历史，不把页面带走。
			if (!visible || page.turnId === turnId) return;
			// 从首页的对话搜出名单：页面换到名单，放得下时助手回到右侧接着聊。
			if (stage && desktop) workspace?.setCopilotOpen(true);
			openSearch(turnId);
		},
		(id) => {
			if (home && homeChat)
				void navigate({ to: "/", search: { chat: id }, replace: true });
		},
	);
	const { chat, pending, busy, saving, loading, error } = session;
	const request = workspace?.request;
	const consume = useEffectEvent(() => {
		if (!request) return;
		workspace?.consumeRequest();
		if (request.kind === "ask") {
			setDraft("");
			void session.send(request.text, request.fresh);
		} else if (request.text) setDraft(request.text);
	});
	useEffect(() => {
		if (
			!visible ||
			!request ||
			(request.kind === "ask" &&
				(busy || saving || (!request.fresh && loading)))
		)
			return;
		consume();
		requestAnimationFrame(() => input.current?.focus());
	}, [request, visible, busy, saving, loading]);
	const count = chat.messages.length;
	const latestId = visible
		? String(pending?.startedAt ?? chat.messages.at(-1)?.id ?? "")
		: "";
	if (!workspace || !nav) return null;
	if (home && !stage) return null;

	const goHome = () => {
		setDraft("");
		workspace.selectSession(null);
		void navigate({ to: "/", search: {} });
	};
	const startNew = () => {
		if (stage) return goHome();
		setDraft("");
		workspace.openSession(null);
		input.current?.focus();
	};
	const select = (picked: RecentSession) => {
		setDraft("");
		if (stage) return void openSession(picked);
		workspace.openSession(picked.sessionId);
		input.current?.focus();
	};
	const content = (
		<>
			<CopilotToolbar
				hasMessages={count > 0 || Boolean(pending)}
				onClose={() => workspace.setCopilotOpen(false)}
				onHome={goHome}
				onNew={startNew}
				onSelect={select}
				session={chat.summary}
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
							context={context}
							onPick={(item) => {
								if (item.action === "send") {
									setDraft("");
									void session.send(item.prompt);
									return;
								}
								setDraft(item.prompt);
								requestAnimationFrame(() => {
									input.current?.focus();
									input.current?.setSelectionRange(
										item.prompt.length,
										item.prompt.length,
									);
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
						const at = Date.parse(message.createdAt);
						if (message.role === "user")
							return (
								<UserBubble key={message.id} at={at} text={message.text} />
							);
						return (
							<div className="flex flex-col gap-2" key={message.id}>
								<Reply
									text={message.text}
									refs={message.refs}
									searches={message.searches}
									activities={message.activities}
									at={at}
									since={Date.parse(
										chat.messages[i - 1]?.createdAt ?? message.createdAt,
									)}
									onShow={showSearch}
								/>
								{message.proposal && (
									<CopilotProposalCard
										disabled={busy || saving}
										proposal={message.proposal}
										sourceText={(id) =>
											chat.messages.find(
												(m) => m.role === "user" && m.id === id,
											)?.text
										}
										actions={{
											edit: (change) =>
												session.edit(
													message.sessionId,
													message.id,
													message.proposal?.revision ?? 0,
													change,
												),
											lookup: (q, signal) =>
												findCopilotCandidates({ data: { q }, signal }),
											preview: (operations) =>
												previewWorkspaceOps({ data: { operations } }),
											commit: (operations, digest, batch) =>
												session.commit(
													message.sessionId,
													message.id,
													message.proposal?.revision ?? 0,
													operations,
													digest,
													batch,
												),
											refresh: () => void router.invalidate(),
										}}
									/>
								)}
							</div>
						);
					})}
					{pending && (
						<Reply {...pending} since={pending.startedAt} onShow={showSearch} />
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
					if (!draft.trim() || busy || saving || loading) return;
					void session.send(draft);
					setDraft("");
				}}
			>
				<ChatInput size={stage ? "middle" : "compact"}>
					{shownTags.length > 0 && (
						<ChatInputHeader>
							{shownTags.map((tag) => (
								<Tag
									className="max-w-full truncate"
									closable
									icon={tag.icon}
									key={tag.key}
									onClose={() =>
										setDismissed((prev) => new Set([...prev, tag.key]))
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
						hint={
							stage && (
								<span className="inline-flex items-center">
									按<Hotkey keys="shift+enter" variant="borderless" />
									换行
								</span>
							)
						}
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
						right={
							<ChatInputSend
								aria-label="发送"
								disabled={!draft.trim() || saving || loading}
								loading={busy}
								onStop={session.stop}
							/>
						}
					/>
				</ChatInput>
			</form>
		</>
	);
	if (stage && stageSlot)
		return createPortal(
			<section
				aria-label="AI 助手"
				className="flex h-full min-h-0 flex-1 flex-col"
			>
				{content}
			</section>,
			stageSlot,
		);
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
