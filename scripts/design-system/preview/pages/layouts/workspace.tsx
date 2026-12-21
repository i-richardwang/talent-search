import { useNavigate, useSearch } from "@tanstack/react-router";
import { useRef, useState } from "react";
import { queryOfSpec } from "#/capabilities/search/compile";
import type { QueryBarHandle } from "#/components/query-bar";
import { SearchLists } from "#/components/sourcing-list-actions";
import type { SearchSpec } from "#/kernel/search/spec";
import { ConversationDrawer } from "#/routes/s/$turnId/-components/conversation-drawer";
import { DetailModal } from "#/routes/s/$turnId/-components/detail-modal";
import { KeyHelp } from "#/routes/s/$turnId/-components/key-help";
import { QueryHeader } from "#/routes/s/$turnId/-components/query-header";
import { ResultList } from "#/routes/s/$turnId/-components/result-list";
import { SidePanel } from "#/routes/s/$turnId/-components/side-panel";
import { Thread } from "#/routes/s/$turnId/-components/thread";
import { WorkspaceLayout } from "#/routes/s/$turnId/-components/workspace-layout";
import { WorkspaceNotices } from "#/routes/s/$turnId/-components/workspace-notices";
import { useWorkspaceSize } from "#/routes/s/$turnId/-lib/media";
import { usePicks } from "#/routes/s/$turnId/-lib/picks";
import { type View, validateView } from "#/routes/s/$turnId/-lib/view-params";
import { Routed, useOpenPersonId } from "../../routed";
import { SPEC } from "../../samples/conditions";
import { OUTCOME } from "../../samples/people";
import { useSampleLists } from "../../samples/sourcing";
import {
	LATEST_TURN,
	LATEST_TURN_ID,
	TASK_TITLE,
	THREAD,
} from "../../samples/thread";
import { PersonPane } from "./detail";
import { LayoutSwitch, Shell } from "./home";

type Scene = "thread" | "detail";
function Workspace() {
	const navigate = useNavigate();
	const personId = useOpenPersonId();
	const size = useWorkspaceSize();
	const { wide } = size;
	const lists = useSampleLists();
	const composer = useRef<QueryBarHandle>(null);
	const [threadOpen, setThreadOpen] = useState(false);
	const [help, setHelp] = useState(false);
	const [spec, setSpec] = useState<SearchSpec>(SPEC);
	const outcome = OUTCOME;
	const view = validateView(useSearch({ strict: false }));
	const picks = usePicks(LATEST_TURN_ID, outcome);
	const noop = () => {};

	const updateView = (next: Partial<View>) =>
		void navigate({
			search: (old) => ({ ...validateView(old), n: undefined, ...next }),
			to: ".",
		});

	const close = () =>
		void navigate({
			params: { turnId: LATEST_TURN_ID },
			replace: true,
			search: {},
			to: "/s/$turnId",
		});

	const conversation = (
		<Thread
			autoFocus={threadOpen}
			composer={composer}
			earlier={THREAD.slice(0, -1)}
			fault={null}
			latest={LATEST_TURN}
			onAnswer={() => true}
			onQuery={() => true}
			onRetry={noop}
			progress={null}
			understanding
			viewing={LATEST_TURN_ID}
			waiting={false}
		/>
	);
	const detail = personId ? <PersonPane personId={personId} /> : null;

	return (
		<>
			<WorkspaceLayout
				size={size}
				header={
					<QueryHeader
						onHelp={() => setHelp(true)}
						right={
							<>
								<SearchLists
									lists={lists.filter(
										(l) => l.status === "active" && l.root === "sample-root",
									)}
									root="sample-root"
								/>
								{!wide && (
									<ConversationDrawer
										onOpenChange={setThreadOpen}
										open={threadOpen}
									>
										{conversation}
									</ConversationDrawer>
								)}
							</>
						}
						title={TASK_TITLE}
					/>
				}
				notices={
					<WorkspaceNotices
						conditions={{
							mode: "conversation",
							list: queryOfSpec(spec).conditions,
							onRevise: (conditions) => {
								setSpec({ query: { conditions } });
								return true;
							},
						}}
						earlier={false}
						facets={outcome.facets}
						latestId={LATEST_TURN_ID}
						onViewChange={updateView}
						turnId={LATEST_TURN_ID}
						view={view}
					/>
				}
				list={
					<ResultList
						canMore={false}
						personId={personId}
						failure={null}
						growing={false}
						wait={null}
						mode="conversation"
						onChange={updateView}
						onEditQuery={noop}
						onMore={noop}
						onReviseQuery={(conditions) => setSpec({ query: { conditions } })}
						outcome={outcome}
						picks={picks}
						spec={spec}
						turnId={LATEST_TURN_ID}
					/>
				}
				panel={
					<SidePanel
						workspaceWidth={size.width}
						conversation={conversation}
						detail={detail}
					/>
				}
				detailModal={
					<DetailModal onClose={close} open={Boolean(personId)}>
						{detail}
					</DetailModal>
				}
			/>
			<KeyHelp
				editable
				mode="conversation"
				onClose={() => setHelp(false)}
				open={help}
				picking
			/>
		</>
	);
}

function SceneSwitch() {
	const navigate = useNavigate();
	const personId = useOpenPersonId();
	const first = OUTCOME.results[0]?.person.personId ?? "T0101";
	return (
		<LayoutSwitch<Scene>
			label="工作台的状态"
			onChange={(next) => {
				void navigate(
					next === "detail"
						? {
								params: { personId: personId ?? first, turnId: LATEST_TURN_ID },
								replace: true,
								to: "/s/$turnId/p/$personId",
							}
						: {
								params: { turnId: LATEST_TURN_ID },
								replace: true,
								search: {},
								to: "/s/$turnId",
							},
				);
			}}
			options={[
				{ label: "右栏：对话线程", value: "thread" },
				{ label: "右栏：人的详情", value: "detail" },
			]}
			value={personId ? "detail" : "thread"}
		/>
	);
}

export function WorkspacePage() {
	return (
		<Routed url={`/s/${LATEST_TURN_ID}`}>
			<Shell>
				<Workspace />
			</Shell>
			<SceneSwitch />
		</Routed>
	);
}
