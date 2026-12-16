import { Link, useRouter } from "@tanstack/react-router";
import { SparklesIcon, SquarePenIcon, XIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ActionIcon } from "#/components/ui/action-icon";
import { Alert } from "#/components/ui/alert";
import { Button } from "#/components/ui/button";
import {
	ChatInput,
	ChatInputArea,
	ChatInputBar,
	ChatInputSend,
} from "#/components/ui/chat-input";
import {
	DrawerBackdrop,
	DrawerPopup,
	DrawerPortal,
	DrawerRoot,
	DrawerTitle,
} from "#/components/ui/drawer";
import { Empty } from "#/components/ui/empty";
import { Hotkey } from "#/components/ui/hotkey";
import { ScrollArea } from "#/components/ui/scroll-area";
import { Tag } from "#/components/ui/tag";
import { Text } from "#/components/ui/text";
import { TextLink } from "#/components/ui/text-link";
import { useViewerPermissions } from "#/components/viewer-permissions";
import { useWorkspaceContext } from "#/components/workspace-context";
import { localDate } from "#/kernel/format";
import {
	COPILOT_MESSAGE_CHARS,
	COPILOT_MESSAGES_MAX,
	type CommitResult,
	type CopilotActivity,
	type CopilotMessage,
	type CopilotPageContext,
	type CopilotProposal,
	type CopilotSearch,
	type WorkspaceOp,
} from "#/kernel/workspace-ops";
import {
	commitWorkspaceOps,
	previewWorkspaceOps,
} from "#/surfaces/rpc/workspace-functions";
import { COPILOT_FAILED, streamCopilot } from "../-lib/copilot-stream";
import {
	CopilotProposalCard,
	type ProposalActions,
} from "./copilot-proposal-card";

type EntryBody =
	| { role: "user"; text: string }
	| {
			role: "assistant";
			text: string;
			proposal: CopilotProposal | null;
			searches: CopilotSearch[];
			committedOps?: WorkspaceOp[];
			committed?: Pick<CommitResult, "applied" | "skipped" | "failed">;
	  }
	| { role: "error"; text: string }
	| { role: "notice"; text: string };

type Entry = EntryBody & { id: number };

/** 正在进行的一轮：正在做的事与已经说出的话。 */
type Pending = { activities: CopilotActivity[]; text: string };

const STOPPED = "已停止";

function upsert(activities: CopilotActivity[], next: CopilotActivity) {
	return activities.some((a) => a.id === next.id)
		? activities.map((a) => (a.id === next.id ? { ...a, ...next } : a))
		: [...activities, next];
}

function contextTags(context: CopilotPageContext) {
	return [
		context.turnId &&
			(context.searchTitle ? `当前搜索：${context.searchTitle}` : "当前搜索"),
		context.listName && `当前清单：${context.listName}`,
		context.selectedPeople?.length &&
			`已选 ${context.selectedPeople.length} 人`,
		context.personName && `当前查看：${context.personName}`,
	].filter((tag): tag is string => Boolean(tag));
}

function historyOf(entries: Entry[], text: string): CopilotMessage[] {
	return [
		...entries.flatMap((e): CopilotMessage[] => {
			if (e.role === "error" || e.role === "notice") return [];
			if (e.role === "user") return [{ role: "user", text: e.text }];
			const searches = e.searches.length ? { searches: e.searches } : {};
			if (!e.proposal)
				return [{ role: "assistant", text: e.text, ...searches }];
			return [
				{
					role: "assistant",
					text: e.text,
					...searches,
					proposal: {
						operations: e.committedOps ?? e.proposal.operations,
						...(e.committed || !e.proposal.ambiguous.length
							? {}
							: { ambiguous: e.proposal.ambiguous }),
						...(e.committed ? { committed: e.committed } : {}),
					},
				},
			];
		}),
		{ role: "user" as const, text },
	]
		.slice(-COPILOT_MESSAGES_MAX)
		.map((m) => ({ ...m, text: m.text.slice(0, COPILOT_MESSAGE_CHARS) }));
}

export function CopilotDrawer() {
	const workspace = useWorkspaceContext();
	const { abilities } = useViewerPermissions();
	const router = useRouter();
	const [entries, setEntries] = useState<Entry[]>([]);
	const [draft, setDraft] = useState("");
	const [pending, setPending] = useState<Pending | null>(null);
	const running = useRef<AbortController | null>(null);
	const nextId = useRef(0);
	const formRef = useRef<HTMLFormElement>(null);
	const endRef = useRef<HTMLDivElement>(null);
	const busy = pending !== null;

	const count = entries.length;
	const said = pending?.text.length ?? -1;
	useEffect(() => {
		if (count || said >= 0) endRef.current?.scrollIntoView({ block: "end" });
	}, [count, said]);
	useEffect(() => () => running.current?.abort(), []);

	if (!workspace) return null;
	const { context, copilotOpen, setCopilotOpen } = workspace;
	const tags = contextTags(context);

	const actions: ProposalActions = {
		preview: (operations) => previewWorkspaceOps({ data: { operations } }),
		commit: (operations) => commitWorkspaceOps({ data: { operations } }),
		refresh: () => void router.invalidate(),
	};

	const add = (entry: EntryBody) =>
		setEntries((list) => [...list, { ...entry, id: nextId.current++ }]);

	const markCommitted = (
		id: number,
		operations: WorkspaceOp[],
		result: CommitResult,
	) =>
		setEntries((list) =>
			list.map((entry) =>
				entry.id === id && entry.role === "assistant"
					? {
							...entry,
							committedOps: operations,
							committed: {
								applied: result.applied,
								skipped: result.skipped,
								failed: result.failed,
							},
						}
					: entry,
			),
		);

	async function send(text: string) {
		const said = text.trim();
		if (!said || busy) return;
		const messages = historyOf(entries, said);
		add({ role: "user", text: said });
		setDraft("");
		const controller = new AbortController();
		running.current = controller;
		let live: Pending = { activities: [], text: "" };
		const update = (next: Pending) => {
			live = next;
			setPending(next);
		};
		update(live);
		let settled = false;
		try {
			await streamCopilot(
				{ messages, context, today: localDate(new Date()) },
				controller.signal,
				(event) => {
					switch (event.type) {
						case "activity":
							update({
								...live,
								activities: upsert(live.activities, event.activity),
							});
							return;
						case "text":
							update({ ...live, text: live.text + event.text });
							return;
						case "text-reset":
							update({ ...live, text: "" });
							return;
						case "result":
							settled = true;
							add({
								role: "assistant",
								...event.result,
								text: event.result.reply,
							});
							return;
						case "error":
							settled = true;
							add({ role: "error", text: event.message });
							return;
					}
				},
			);
			if (!settled) add({ role: "error", text: COPILOT_FAILED });
		} catch (error) {
			if (controller.signal.aborted) {
				const partial = live.text.trim();
				if (partial)
					add({
						role: "assistant",
						text: partial,
						proposal: null,
						searches: [],
					});
				add({ role: "notice", text: STOPPED });
			} else
				add({
					role: "error",
					text:
						error instanceof Error && error.message
							? error.message
							: COPILOT_FAILED,
				});
		} finally {
			running.current = null;
			setPending(null);
		}
	}

	const prompts = [
		...(abilities["pool:operate"]
			? [
					"刚和他通完电话，对机会持开放态度，约了下周三再聊，帮我记一下",
					"外部人才库里有哪些还没触达的候选人",
				]
			: []),
		...(abilities["list:write"]
			? [
					"把已选的人加入一份新清单，叫「平台负责人储备」",
					"把他加入当前清单，阶段设为跟进中",
					"我有哪些进行中的寻访清单",
				]
			: []),
	].slice(0, 3);

	return (
		<DrawerRoot onOpenChange={setCopilotOpen} open={copilotOpen}>
			<DrawerPortal>
				<DrawerBackdrop />
				<DrawerPopup width="var(--container-detail-wide)">
					<div className="ui-drawer-header">
						<DrawerTitle>整理助手</DrawerTitle>
						<div className="flex items-center gap-1">
							<Button
								disabled={busy || entries.length === 0}
								icon={SquarePenIcon}
								onClick={() => setEntries([])}
								size="small"
								type="text"
							>
								新对话
							</Button>
							<ActionIcon
								icon={XIcon}
								onClick={() => setCopilotOpen(false)}
								size="header"
								title="关闭"
								tooltipProps={{ hotkey: "esc" }}
							/>
						</div>
					</div>
					<ScrollArea
						className="min-h-0 flex-1"
						contentClassName="flex min-h-full flex-col gap-4 px-4 py-3"
					>
						{entries.length === 0 && !busy ? (
							<Empty
								action={
									<div className="flex flex-col items-stretch gap-2">
										{prompts.map((p) => (
											<Button key={p} onClick={() => void send(p)} size="small">
												{p}
											</Button>
										))}
									</div>
								}
								description="说一句要做的事，整理好后由你确认再执行"
								icon={SparklesIcon}
								title="要整理什么？"
							/>
						) : (
							entries.map((entry) => (
								<ThreadEntry
									actions={actions}
									entry={entry}
									key={entry.id}
									onCommitted={(ops, result) =>
										markCommitted(entry.id, ops, result)
									}
								/>
							))
						)}
						{pending && <PendingReply pending={pending} />}
						<div ref={endRef} />
					</ScrollArea>
					<form
						className="flex flex-none flex-col gap-2 border-divider border-t px-4 py-3"
						onSubmit={(e) => {
							e.preventDefault();
							void send(draft);
						}}
						ref={formRef}
					>
						{tags.length > 0 && (
							<div className="flex flex-wrap gap-1">
								{tags.map((tag) => (
									<Tag key={tag} size="small">
										{tag}
									</Tag>
								))}
							</div>
						)}
						<ChatInput>
							<ChatInputArea
								aria-label="告诉整理助手要做的事"
								hint={
									<span className="inline-flex items-center">
										按<Hotkey keys="shift+enter" variant="borderless" />
										换行
									</span>
								}
								maxLength={COPILOT_MESSAGE_CHARS}
								onChange={(e) => setDraft(e.target.value)}
								onKeyDown={(e) => {
									if (e.key !== "Enter" || e.shiftKey) return;
									if (e.nativeEvent.isComposing) return;
									e.preventDefault();
									formRef.current?.requestSubmit();
								}}
								placeholder="例如：把已选的人加入清单"
								value={draft}
							/>
							<ChatInputBar
								right={
									<ChatInputSend
										aria-label="发送"
										disabled={draft.trim() === ""}
										loading={busy}
										onStop={() => running.current?.abort()}
									/>
								}
							/>
						</ChatInput>
					</form>
				</DrawerPopup>
			</DrawerPortal>
		</DrawerRoot>
	);
}

function ThreadEntry({
	entry,
	actions,
	onCommitted,
}: {
	entry: Entry;
	actions: ProposalActions;
	onCommitted: (operations: WorkspaceOp[], result: CommitResult) => void;
}) {
	if (entry.role === "user")
		return (
			<div className="max-w-[85%] self-end whitespace-pre-wrap rounded-lg bg-fill-secondary px-3 py-2">
				{entry.text}
			</div>
		);
	if (entry.role === "error") return <Alert title={entry.text} type="error" />;
	if (entry.role === "notice")
		return (
			<Text size="sm" type="secondary">
				{entry.text}
			</Text>
		);
	return (
		<div className="flex flex-col gap-2">
			<Text as="p" className="whitespace-pre-wrap">
				{entry.text}
			</Text>
			{entry.searches.length > 0 && (
				<div className="flex flex-col items-start gap-1">
					{entry.searches.map((search) => (
						<TextLink
							key={search.turnId}
							render={
								<Link params={{ turnId: search.turnId }} to="/s/$turnId" />
							}
						>
							{search.title ? `查看搜索结果：${search.title}` : "查看搜索结果"}
						</TextLink>
					))}
				</div>
			)}
			{entry.proposal && (
				<CopilotProposalCard
					actions={actions}
					onCommitted={onCommitted}
					proposal={entry.proposal}
				/>
			)}
		</div>
	);
}

function PendingReply({ pending }: { pending: Pending }) {
	const doing = pending.activities.filter((a) => a.state === "running");
	return (
		<div className="flex flex-col gap-2">
			{doing.map((activity) => (
				<Text key={activity.id} shiny size="sm" type="secondary">
					{activity.detail
						? `${activity.label}：${activity.detail}`
						: activity.label}
				</Text>
			))}
			{pending.text ? (
				<Text as="p" className="whitespace-pre-wrap">
					{pending.text}
				</Text>
			) : (
				doing.length === 0 && (
					<Text shiny size="sm" type="secondary">
						正在整理…
					</Text>
				)
			)}
		</div>
	);
}
