import { useMatchRoute, useNavigate, useRouter } from "@tanstack/react-router";
import {
	ChevronRightIcon,
	ListIcon,
	SearchIcon,
	SparklesIcon,
	UserRoundIcon,
	UsersIcon,
} from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { Alert } from "#/components/ui/alert";
import { Block, BlockLink } from "#/components/ui/block";
import {
	ChatInput,
	ChatInputArea,
	ChatInputBar,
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
import { Empty } from "#/components/ui/empty";
import { Icon } from "#/components/ui/icon";
import { Markdown } from "#/components/ui/markdown";
import { Tag } from "#/components/ui/tag";
import { Text } from "#/components/ui/text";
import { useViewerPermissions } from "#/components/viewer-permissions";
import { useWorkspaceContext } from "#/components/workspace-context";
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
import { useNavControl } from "./nav-control";
import { ThreadScrollArea } from "./thread-scroll-area";

function contextTags(context: CopilotPageContext) {
	return [
		context.turnId
			? {
					icon: SearchIcon,
					label: context.searchTitle
						? `当前搜索：${context.searchTitle}`
						: "当前搜索",
				}
			: null,
		context.listName
			? { icon: ListIcon, label: `当前清单：${context.listName}` }
			: null,
		context.selectedPeople?.length
			? {
					icon: UsersIcon,
					label: `已选 ${context.selectedPeople.length} 人`,
				}
			: null,
		context.personName
			? { icon: UserRoundIcon, label: `当前查看：${context.personName}` }
			: null,
	].filter((tag): tag is NonNullable<typeof tag> => Boolean(tag));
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
								<Text type="secondary">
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
			{searches?.map((search) => (
				<Block
					key={search.turnId}
					horizontal
					clickable
					selected={turnId === search.turnId}
					align="center"
					gap={8}
					padding={12}
					variant="outlined"
				>
					<Icon icon={SearchIcon} className="shrink-0 text-fg-secondary" />
					<BlockLink
						className="min-w-0 flex-1 truncate text-start"
						render={
							<button type="button" onClick={() => onShow(search.turnId)} />
						}
					>
						{search.title || "搜索结果"}
					</BlockLink>
					<Text size="sm" type="secondary">
						{search.status === "running"
							? "正在搜索…"
							: search.status === "failed"
								? "未完成"
								: turnId === search.turnId
									? "当前查看"
									: "查看结果"}
					</Text>
				</Block>
			))}
		</AssistantReply>
	);
}

export function GlobalRightPanel({
	canDockAssistant: desktop,
	assistantMaxWidth,
}: {
	canDockAssistant: boolean;
	assistantMaxWidth: number;
}) {
	const workspace = useWorkspaceContext();
	const nav = useNavControl();
	const { abilities } = useViewerPermissions();
	const router = useRouter();
	const navigate = useNavigate();
	const { reload } = useRecents();

	const [draft, setDraft] = useState("");
	const input = useRef<HTMLTextAreaElement>(null);

	const open = Boolean(workspace?.copilotOpen);
	const context = workspace?.context ?? { page: "other" };
	function showSearch(turnId: string, closeOnMobile = false) {
		void reload();
		void navigate({ to: "/s/$turnId", params: { turnId }, search: {} });
		if (closeOnMobile && !desktop) workspace?.setCopilotOpen(false);
	}
	const session = useCopilotSession(context, (id, first) =>
		first ? showSearch(id, false) : void reload(),
	);
	const { chat, pending, busy, loading, error } = session;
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
			!open ||
			!request ||
			(request.kind === "ask" && (busy || (!request.fresh && loading)))
		)
			return;
		consume();
		requestAnimationFrame(() => input.current?.focus());
	}, [request, open, busy, loading]);
	const count = chat.messages.length;
	const latestId = open
		? String(pending?.startedAt ?? chat.messages.at(-1)?.id ?? "")
		: "";
	if (!workspace || !nav) return null;
	const tags = contextTags(context);
	const prompts = [
		"找做过推荐算法、带过团队的人",
		...(abilities["list:write"]
			? ["把已选的人加入一份新清单", "我有哪些进行中的寻访清单？"]
			: []),
		...(abilities["pool:operate"] ? ["帮我整理今天要跟进的人"] : []),
	].slice(0, 3);
	const content = (
		<>
			<CopilotToolbar
				session={chat.summary}
				onClose={() => workspace.setCopilotOpen(false)}
				onSelect={(id) => {
					workspace.openSession(id);
					setDraft("");
					input.current?.focus();
				}}
			/>
			<ThreadScrollArea
				latestId={latestId}
				viewing={latestId}
				phase={busy ? "running" : "settled"}
				stepCount={
					(pending?.text.length ?? 0) + (pending?.activities.length ?? 0)
				}
			>
				<div className="flex min-h-full flex-col px-4 pb-4">
					{!count && !loading && !error && (
						<div className="my-auto">
							<Empty
								title="今天想做什么？"
								description="可以找人、查看资料，或整理待确认的操作"
								icon={SparklesIcon}
								action={
									<div className="mt-3 flex w-full flex-col gap-1.5">
										{prompts.map((prompt) => (
											<Block
												key={prompt}
												clickable
												horizontal
												align="center"
												gap={8}
												paddingBlock={8}
												paddingInline={12}
												variant="filled"
											>
												<BlockLink
													className="min-w-0 flex-1 truncate text-start text-fg-secondary text-sm"
													render={
														<button
															type="button"
															onClick={() => {
																setDraft(prompt);
																input.current?.focus();
															}}
														/>
													}
												>
													{prompt}
												</BlockLink>
												<Icon
													className="shrink-0 text-fg-tertiary"
													icon={ChevronRightIcon}
													size="small"
												/>
											</Block>
										))}
									</div>
								}
							/>
						</div>
					)}
					{loading && !error && (
						<Text type="secondary" shiny>
							正在加载对话…
						</Text>
					)}
					{chat.messages.map((message, i) => {
						if (message.status === "running" && pending) return null;
						const at = Date.parse(message.createdAt);
						if (message.role === "user")
							return (
								<UserBubble key={message.id} at={at} text={message.text} />
							);
						return (
							<div key={message.id}>
								<Reply
									text={message.text}
									searches={message.searches}
									activities={message.activities}
									at={at}
									since={Date.parse(
										chat.messages[i - 1]?.createdAt ?? message.createdAt,
									)}
									onShow={(id) => showSearch(id, true)}
								/>
								{message.proposal && (
									<CopilotProposalCard
										proposal={message.proposal}
										actions={{
											preview: async (operations) =>
												(await previewWorkspaceOps({ data: { operations } }))
													.items,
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
							onShow={(id) => showSearch(id, true)}
						/>
					)}
					{error && <Alert title={error} type="error" />}
				</div>
			</ThreadScrollArea>
			<form
				className="flex flex-none flex-col gap-2 px-3 pb-3"
				onSubmit={(e) => {
					e.preventDefault();
					if (!draft.trim() || busy || loading) return;
					void session.send(draft);
					setDraft("");
				}}
			>
				{tags.length > 0 && (
					<div className="flex flex-wrap gap-1.5">
						{tags.map((tag) => (
							<Tag
								className="max-w-full truncate"
								icon={tag.icon}
								key={tag.label}
								size="small"
							>
								{tag.label}
							</Tag>
						))}
					</div>
				)}
				<ChatInput>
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
