import {
	createFileRoute,
	notFound,
	Outlet,
	useLoaderData,
	useNavigate,
	useParams,
	useRouter,
} from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useDeployment } from "#/components/deployment-context";
import { siblingNavigation } from "#/components/person-drawer";
import { SearchLists } from "#/components/sourcing-list-actions";
import { useWorkspaceSplit } from "#/components/ui/app-layout";
import { toast } from "#/components/ui/toast";
import { useViewerPermissions } from "#/components/viewer-permissions";
import {
	usePublishSelection,
	usePublishWorkspaceContext,
	useWorkspaceContext,
} from "#/components/workspace-context";
import {
	activeConditions,
	labelsInSentence,
	type QueryCondition,
} from "#/kernel/search/query";
import { emptyFacets, type SearchOutcome } from "#/kernel/search/result";
import { emptySpec } from "#/kernel/search/spec";
import { NOTHING_TO_READ, standingOf } from "#/kernel/search/verification";
import { SEARCH_TITLE_MAX } from "#/kernel/workspace-ops";
import {
	loadPersonMatch,
	loadWorkbench,
} from "#/surfaces/rpc/search-functions";
import { TurnNotFound } from "../../-components/dead-end";
import type { Composer } from "../../-components/mode-select";
import { useCommit } from "../../-lib/commit";
import { refreshRoute } from "../../-lib/refresh";
import { ConversationDrawer } from "./-components/conversation-drawer";
import { KeyHelp } from "./-components/key-help";
import { QueryHeader } from "./-components/query-header";
import { ResultList } from "./-components/result-list";
import { answerAt, Note, Process, Thread } from "./-components/thread";
import { WorkspaceLayout } from "./-components/workspace-layout";
import { WorkspaceNotices } from "./-components/workspace-notices";
import { useAttempt } from "./-lib/attempt";
import { useCloseDetail, useEditQuery } from "./-lib/edit-query";
import {
	SiblingContext,
	showPerson,
	useKeyboardFlow,
} from "./-lib/keyboard-flow";
import { listWait, useNavPhase } from "./-lib/nav-phase";
import { usePicking, usePicks } from "./-lib/picks";
import { useTurnVerify, VerificationContext } from "./-lib/turn-verify";
import {
	activeView,
	canLoadMore,
	changesFilters,
	morePage,
	pageLimit,
	rosterView,
	toFilters,
	type View,
	validateView,
} from "./-lib/view-params";

// 保持稳定引用，避免结果返回前反复重绑键盘监听
const NO_OUTCOME: SearchOutcome = {
	order: "evidence",
	verifiable: false,
	claims: [],
	results: [],
	facets: emptyFacets(),
	total: 0,
	...NOTHING_TO_READ,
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
				view: rosterView(deps),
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
	const { understanding, assessAvailable } = useLoaderData({
		from: "__root__",
	});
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
	// 后台处理始终针对链尾轮次，查看历史轮次时也接着看它的进度
	const {
		working,
		fault: attemptFault,
		retry: retryAttempt,
		stop: stopAttempt,
		progress,
	} = useAttempt(latest);
	const pending = settledSpec === null;

	const { abilities, copilot } = useViewerPermissions();
	const workspace = useWorkspaceContext();
	const composer: Composer = copilot || understanding ? "sentence" : "keyword";
	const wide = useWorkspaceSplit();
	const open = Boolean(personId);
	const closeDetail = useCloseDetail(turnId, view);
	const {
		composer: queryBar,
		editQuery: editSearch,
		example,
		keywordBar,
		setThreadOpen,
		threadOpen,
	} = useEditQuery({ closeDetail, composer, open, turnId, wide });

	const editQuery =
		copilot && workspace
			? (example?: string) =>
					workspace.requestCopilot({ kind: "focus", text: example })
			: editSearch;
	const spec = settledSpec ?? EMPTY_SPEC;
	const outcome = result ?? NO_OUTCOME;
	const router = useRouter();
	const picks = usePicks(turnId, outcome, rosterView(view));
	const filters = toFilters(view);
	const verification = useTurnVerify({
		turnId,
		outcome,
		assessAvailable,
		filters,
		viewing: rosterView(view),
		refresh: () => refreshRoute(router, "/s/$turnId"),
		onMoved: picks.remove,
		standing: (id) =>
			loadPersonMatch({ data: { turnId, filters, personId: id } }).then((m) =>
				m ? standingOf(m.verification.claims) : null,
			),
	});
	const { results } = outcome;
	const failed =
		!earlier && attemptFault
			? { fault: attemptFault, onRetry: retryAttempt }
			: null;
	const wait = listWait(
		pending && working ? "understanding" : null,
		progress?.startedAt ?? null,
		nav,
	);

	const updateView = (next: Partial<View>) => {
		// 名单即将换成另一批人：不等新名单返回，先停掉为旧名单发起的核验。
		if (changesFilters(next)) verification.abort();
		return navigate({
			to: ".",
			search: (old) => ({ ...old, n: undefined, ...next }),
		});
	};

	const reviseTo = (conditions: QueryCondition[]) =>
		commit({ kind: "spec", spec: { conditions } }, { from: turnId });

	const followUp = (text: string, from: string) =>
		copilot && workspace
			? workspace.requestCopilot({ kind: "ask", text, fresh: false })
			: commit({ kind: "sentence", text }, { from });
	const say =
		composer === "sentence"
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
	const title =
		turn.title ?? (labelsInSentence(activeConditions(settledSpec)) || null);
	usePublishWorkspaceContext({
		page: "search",
		turnId,
		...(title ? { searchTitle: title.slice(0, SEARCH_TITLE_MAX) } : {}),
	});
	usePublishSelection([...picks.picked.values()]);

	const canMore = canLoadMore(
		view,
		view.excluded && outcome.order === "evidence"
			? outcome.excluded
			: outcome.total,
	);

	const conversation =
		!copilot && (understanding || thread.some((t) => t.said !== null)) ? (
			<Thread
				autoFocus={threadOpen}
				composer={queryBar}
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
	const siblings = personId
		? siblingNavigation(
				results.map((r) => r.person),
				personId,
				(target) => showPerson(navigate, { turnId, view }, target),
			)
		: undefined;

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
			<WorkspaceLayout
				conversation={wide && conversation}
				detail={
					open && (
						<VerificationContext value={verification}>
							<SiblingContext value={siblings}>
								<Outlet />
							</SiblingContext>
						</VerificationContext>
					)
				}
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
						failure={failed}
						growing={nav.growing}
						composer={composer}
						onChange={updateView}
						onEditQuery={editQuery}
						onMore={() => updateView(morePage(view))}
						onReviseQuery={reviseTo}
						onSay={say}
						onStop={(!earlier && stopAttempt) || undefined}
						outcome={outcome}
						excluded={view.excluded}
						verification={verification}
						picks={picks}
						spec={spec}
						turnId={turnId}
						wait={wait}
					/>
				}
				notices={
					<WorkspaceNotices
						assistant={
							copilot && (
								<>
									{/* 助手开着时过程就在它的回复里，名单上方不再重复一份。 */}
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
							settledSpec || composer === "keyword"
								? {
										list: spec.conditions,
										onRevise: reviseTo,
										keywordOnly: composer === "keyword",
										bar: keywordBar,
									}
								: null
						}
						earlier={earlier}
						facets={outcome.facets}
						latestId={latest.id}
						onViewChange={updateView}
						turnId={turnId}
						view={view}
					/>
				}
			/>
			<KeyHelp
				composer={composer}
				onClose={() => setHelp(false)}
				open={help}
				picking={picking.enabled}
			/>
		</>
	);
}
