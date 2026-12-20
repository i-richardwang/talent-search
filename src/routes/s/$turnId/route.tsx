import {
	createFileRoute,
	notFound,
	Outlet,
	useLoaderData,
	useNavigate,
	useParams,
} from "@tanstack/react-router";
import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { queryOfSpec } from "#/capabilities/search/compile";
import { keywordsOf, keywordTitle } from "#/capabilities/search/keywords";
import { emptyFacets, type SearchOutcome } from "#/capabilities/search/result";
import { useDeployment } from "#/components/deployment-context";
import { SearchLists } from "#/components/sourcing-list-actions";
import { toast } from "#/components/ui/toast";
import { useViewerPermissions } from "#/components/viewer-permissions";
import {
	usePublishSelection,
	usePublishWorkspaceContext,
	useWorkspaceContext,
} from "#/components/workspace-context";
import type { Condition } from "#/kernel/search/condition";
import type { QueryCondition } from "#/kernel/search/query";
import { emptySpec, type SearchSpec } from "#/kernel/search/spec";
import { SEARCH_TITLE_MAX } from "#/kernel/workspace-ops";
import { loadWorkbench } from "#/surfaces/rpc/search-functions";
import { TurnNotFound } from "../../-components/dead-end";
import { useCommit } from "../../-lib/commit";
import { ConversationDrawer } from "./-components/conversation-drawer";
import { DetailModal } from "./-components/detail-modal";
import { KeyHelp } from "./-components/key-help";
import { QueryHeader } from "./-components/query-header";
import { ResultList } from "./-components/result-list";
import { SidePanel } from "./-components/side-panel";
import { answerAt, Note, Process, Thread } from "./-components/thread";
import { WorkspaceLayout } from "./-components/workspace-layout";
import { WorkspaceNotices } from "./-components/workspace-notices";
import { useAttempt } from "./-lib/attempt";
import { useCloseDetail, useEditQuery } from "./-lib/edit-query";
import { useKeyboardFlow } from "./-lib/keyboard-flow";
import { useWorkspaceSize } from "./-lib/media";
import { listWait, useNavPhase } from "./-lib/nav-phase";
import { usePicking, usePicks } from "./-lib/picks";
import {
	activeView,
	canLoadMore,
	morePage,
	pageLimit,
	toFilters,
	type View,
	validateView,
} from "./-lib/view-params";

// 保持稳定引用，避免结果返回前反复重绑键盘监听
const NO_OUTCOME: SearchOutcome = {
	order: "evidence",
	claims: [],
	results: [],
	facets: emptyFacets(),
	total: 0,
	empty: null,
};
const EMPTY_SPEC = emptySpec();

export const Route = createFileRoute("/s/$turnId")({
	validateSearch: validateView,
	loaderDeps: ({ search }) => search,
	loader: async ({ params, deps }) => {
		const data = await loadWorkbench({
			data: {
				turnId: params.turnId,
				filters: toFilters(deps),
				limit: pageLimit(deps),
			},
		});
		if (!data) throw notFound();
		return data;
	},
	component: Workbench,
	notFoundComponent: TurnNotFound,
});

function Workbench() {
	const { thread, lists, result } = Route.useLoaderData();
	const { turnId } = Route.useParams();
	const { understanding } = useLoaderData({ from: "__root__" });
	// loader 保证 thread 非空且包含当前 turnId
	const turn = thread.find((t) => t.id === turnId) as (typeof thread)[number];
	const latest = thread[thread.length - 1] as (typeof thread)[number];
	const earlier = latest.id !== turnId;
	const { spec: settledSpec } = turn;
	const { modules } = useDeployment();
	const view = activeView(Route.useSearch(), modules);
	const navigate = useNavigate();
	const { personId } = useParams({ strict: false });
	const { commit, error: commitError } = useCommit();
	useEffect(() => {
		if (commitError) toast.error(commitError);
	}, [commitError]);

	const nav = useNavPhase();
	// 后台处理始终针对链尾轮次，查看历史轮次时仍持续轮询最新进度
	const {
		working,
		fault: attemptFault,
		retry: retryAttempt,
		progress,
	} = useAttempt(latest);
	const pending = settledSpec === null;
	const completable = !pending && !earlier;

	const { mode } = turn;
	const { abilities, copilot } = useViewerPermissions();
	const workspace = useWorkspaceContext();
	const editable = copilot || mode === "keyword" || understanding;
	const size = useWorkspaceSize();
	const { wide } = size;
	const open = Boolean(personId);
	// 仅移动挂载点，跨越并排布局断点时保留档案的页签、草稿和页面上下文。
	const [host, setHost] = useState<HTMLDivElement | null>(null);
	const place = useCallback(
		(slot: HTMLDivElement | null) => {
			if (!slot) return;
			const target = host ?? document.createElement("div");
			slot.append(target);
			if (!host) setHost(target);
		},
		[host],
	);
	const detail = open ? <div ref={place} /> : null;
	const closeDetail = useCloseDetail(turnId, view);
	const {
		composer,
		editQuery: editSearch,
		example,
		keywordBar,
		setThreadOpen,
		threadOpen,
	} = useEditQuery({ closeDetail, mode, open, turnId, wide });

	const editQuery =
		copilot && workspace
			? (example?: string) =>
					workspace.requestCopilot({ kind: "focus", text: example })
			: editSearch;
	const spec = settledSpec ?? EMPTY_SPEC;
	const outcome = result ?? NO_OUTCOME;
	const { results, total } = outcome;
	// 已有名单时仅在出现新步骤后才提示补人，避免无增量时闪现；空名单时始终提示，防止提前出现空态
	const completing =
		completable &&
		working &&
		((progress?.trace.length ?? 0) > 0 || results.length === 0);
	const failed =
		!earlier && attemptFault
			? { fault: attemptFault, onRetry: retryAttempt }
			: null;
	const wait = listWait(
		pending && working ? "understanding" : completing ? "completing" : null,
		progress?.startedAt ?? null,
		nav,
	);

	const updateView = (next: Partial<View>) =>
		navigate({ to: ".", search: (old) => ({ ...old, n: undefined, ...next }) });

	const keywords =
		mode === "keyword" && "conditions" in spec
			? keywordsOf(spec.conditions)
			: null;
	const query = queryOfSpec(spec);

	const reviseSpec = (next: SearchSpec) =>
		commit({ kind: "spec", spec: next }, { from: turnId });

	const continueSearch =
		mode === "conversation" && understanding
			? () => reviseSpec(spec)
			: undefined;

	const reviseTo = (conditions: QueryCondition[]) =>
		reviseSpec({ query: { conditions } });
	const reviseKeywords = (conditions: Condition[]) =>
		reviseSpec({ conditions });

	const followUp = (text: string, from: string) =>
		copilot && workspace
			? workspace.requestCopilot({ kind: "ask", text, fresh: false })
			: commit({ kind: "sentence", text }, { from });
	const say =
		mode === "conversation" && (copilot || understanding)
			? (text: string) => followUp(text, turnId)
			: undefined;

	// 回答始终挂载到链尾轮次（AI 提问所在轮），与当前浏览轮次无关
	const answer = (text: string) => followUp(text, latest.id);
	const choices =
		latest.spec && (copilot || wide || threadOpen)
			? latest.notes?.choices
			: null;
	const choose =
		choices &&
		((n: number) => {
			const picked = answerAt(choices, n);
			if (picked) answer(picked);
		});

	const picking = usePicking();
	const picks = usePicks(turnId, outcome);
	const title =
		mode === "conversation" ? turn.title : keywords && keywordTitle(keywords);
	usePublishWorkspaceContext({
		page: "search",
		turnId,
		...(title ? { searchTitle: title.slice(0, SEARCH_TITLE_MAX) } : {}),
	});
	usePublishSelection([...picks.picked.values()]);

	const canMore = canLoadMore(view, total);

	const conversation =
		!copilot && mode === "conversation" ? (
			<Thread
				autoFocus={threadOpen}
				composer={composer}
				example={example}
				earlier={thread.slice(0, -1)}
				fault={attemptFault}
				latest={latest}
				progress={progress}
				onAnswer={answer}
				onQuery={(input) => commit(input, { from: turnId })}
				onRetry={retryAttempt}
				understanding={understanding}
				viewing={turnId}
				waiting={working && latest.spec === null}
			/>
		) : null;

	const [help, setHelp] = useState(false);

	useKeyboardFlow({
		onChoose: choose ?? undefined,
		onClearPicks: picking.enabled ? picks.clear : undefined,
		onCloseDetail: closeDetail,
		onEditQuery: editQuery,
		onHelp: () => setHelp(true),
		onPick: picking.enabled ? picks.toggle : undefined,
		picked: picks.picked.size,
		results,
		personId,
		turnId,
		view,
	});

	return (
		<>
			{open && host && createPortal(<Outlet />, host)}
			<WorkspaceLayout
				size={size}
				header={
					<QueryHeader
						onHelp={() => setHelp(true)}
						right={
							<>
								{abilities["list:read"] && (
									<SearchLists lists={lists} root={thread[0]?.id} />
								)}
								{!wide && conversation && (
									<ConversationDrawer
										onOpenChange={setThreadOpen}
										open={threadOpen}
									>
										{conversation}
									</ConversationDrawer>
								)}
							</>
						}
						title={title}
					/>
				}
				list={
					<ResultList
						root={thread[0]?.id}
						canMore={canMore}
						personId={personId}
						failure={results.length === 0 ? failed : null}
						growing={nav.growing}
						mode={mode}
						onChange={updateView}
						onContinue={continueSearch}
						onEditQuery={
							mode === "keyword" ? editSearch : editable ? editQuery : undefined
						}
						onMore={() => updateView(morePage(view))}
						onReviseQuery={reviseTo}
						onSay={say}
						outcome={outcome}
						picks={picks}
						spec={spec}
						turnId={turnId}
						wait={wait}
					/>
				}
				notices={
					<WorkspaceNotices
						assistant={
							copilot &&
							mode === "conversation" && (
								<>
									{working &&
										!workspace?.copilotOpen &&
										(progress?.trace.length ? (
											<Process
												steps={progress.trace}
												since={progress.startedAt}
												live
											/>
										) : (
											<span role="status">正在搜索…</span>
										))}
									{latest.notes && (latest.notes.says || choices) && (
										<Note notes={latest.notes} next={null} onAnswer={answer} />
									)}
								</>
							)
						}
						conditions={
							mode === "conversation"
								? {
										mode,
										list: query.conditions,
										onRevise: reviseTo,
									}
								: {
										mode,
										keywords,
										onSearch: reviseKeywords,
										bar: keywordBar,
									}
						}
						earlier={earlier}
						facets={outcome.facets}
						incomplete={
							results.length > 0 && !(completable && working)
								? (outcome.incomplete ?? null)
								: null
						}
						notCompleted={results.length > 0 ? failed : null}
						onContinue={continueSearch}
						latestId={latest.id}
						onViewChange={updateView}
						turnId={turnId}
						view={view}
					/>
				}
				panel={
					!copilot &&
					(open || conversation) && (
						<SidePanel
							conversation={conversation}
							workspaceWidth={size.width}
							detail={detail}
						/>
					)
				}
				detailModal={
					<DetailModal onClose={() => void closeDetail()} open={open}>
						{detail}
					</DetailModal>
				}
			/>
			<KeyHelp
				editable={editable}
				mode={mode}
				onClose={() => setHelp(false)}
				open={help}
				picking={picking.enabled}
			/>
		</>
	);
}
