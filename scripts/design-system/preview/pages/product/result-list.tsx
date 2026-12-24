import { useState } from "react";
import { Block } from "#/components/ui/block";
import { Checkbox } from "#/components/ui/checkbox";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "#/components/ui/table";
import type { AttemptFault } from "#/kernel/search/attempt-fault";
import type { SearchSpec } from "#/kernel/search/query";
import {
	type Listing,
	listingOf,
	type SearchOutcome,
} from "#/kernel/search/result";
import type { Composer } from "#/routes/-components/mode-select";
import { SKELETON_DELAY } from "#/routes/-lib/delayed";
import { ELAPSED_SHOW_AFTER_MS } from "#/routes/-lib/elapsed";
import { ResultList } from "#/routes/s/$turnId/-components/result-list";
import type { ListWait } from "#/routes/s/$turnId/-lib/nav-phase";
import { usePicks } from "#/routes/s/$turnId/-lib/picks";
import type { TurnVerification } from "#/routes/s/$turnId/-lib/turn-verify";
import { Control, Controls } from "../../kit/controls";
import { DocPage } from "../../kit/page";
import { Segmented } from "../../kit/segmented";
import { Example, ExampleGrid } from "../../kit/stage";
import { Routed } from "../../routed";
import {
	EMPTIES,
	JUDGED_SPEC,
	KEYWORD_SPEC,
	MASTER,
	SPEC,
} from "../../samples/conditions";
import {
	EMPTY_OUTCOME,
	firstOf,
	JUDGED_OUTCOME,
	OUTCOME,
	OVER_LIMIT,
	PEOPLE_OUTCOME,
	TWO_PAGES,
} from "../../samples/people";
import { LATEST_TURN_ID } from "../../samples/thread";

type ListProps = {
	outcome?: SearchOutcome;
	spec?: SearchSpec;
	composer?: Composer;
	personId?: string;
	wait?: ListWait | null;
	canMore?: boolean;
	fault?: AttemptFault | null;
	verification?: TurnVerification;
};

function List({
	outcome = OUTCOME,
	spec = SPEC,
	composer = "sentence",
	personId,
	wait = null,
	canMore = false,
	fault = null,
	verification,
}: ListProps) {
	const picks = usePicks(LATEST_TURN_ID, listingOf(outcome));
	const [growing, setGrowing] = useState(false);
	const grow = () => {
		setGrowing(true);
		window.setTimeout(() => setGrowing(false), 1200);
	};
	const noop = () => {};
	return (
		<Routed url={`/s/${LATEST_TURN_ID}`}>
			<ResultList
				canMore={canMore}
				personId={personId}
				failure={fault ? { fault, onRetry: noop } : null}
				growing={growing}
				composer={composer}
				onChange={noop}
				onEditQuery={noop}
				onMore={grow}
				onReviseQuery={noop}
				outcome={outcome}
				picks={picks}
				spec={spec}
				turnId={LATEST_TURN_ID}
				verification={verification}
				wait={wait}
			/>
		</Routed>
	);
}

const VERIFYING: TurnVerification = {
	abort: () => {},
	available: true,
	busy: true,
	failed: false,
	hasMore: false,
	progress: { confirmed: 3, done: 48, excluded: 45, failed: 0, total: 150 },
	rechecking: new Set(),
	retry: () => {},
	reverifyPerson: () => {},
	verifyMore: () => {},
};

const UNFINISHED: TurnVerification = {
	...VERIFYING,
	busy: false,
	failed: true,
	hasMore: true,
	progress: null,
};

type StateProps = Omit<ListProps, "outcome"> & { outcome?: Listing };

type State =
	| "list"
	| "people"
	| "refreshing"
	| "searching"
	| "empty"
	| "failed";

const STATE_PROPS: Record<State, StateProps> = {
	empty: { outcome: EMPTY_OUTCOME },
	failed: { fault: "unreachable" },
	list: {},
	people: {
		outcome: PEOPLE_OUTCOME,
		spec: { conditions: [MASTER] },
	},
	refreshing: { wait: { list: "dim", phase: "searching", since: null } },
	searching: { wait: { list: "skeleton", phase: "searching", since: null } },
};

function Playground() {
	const [state, setState] = useState<State>("list");
	const [many, setMany] = useState(false);
	const [open, setOpen] = useState(false);
	const base = STATE_PROPS[state];
	const outcome = base.outcome ?? OUTCOME;
	const props: ListProps = {
		...base,
		canMore: many,
		personId: open ? "T0101" : undefined,
		outcome: many
			? firstOf(outcome, outcome.results.length, TWO_PAGES)
			: outcome,
	};
	return (
		<div className="flex flex-col gap-4">
			<Controls>
				<Control label="状态">
					<Segmented<State>
						onChange={setState}
						options={[
							{ label: "按匹配度", value: "list" },
							{ label: "按人排", value: "people" },
							{ label: "改筛选", value: "refreshing" },
							{ label: "换问题", value: "searching" },
							{ label: "没有结果", value: "empty" },
							{ label: "理解失败", value: "failed" },
						]}
						value={state}
					/>
				</Control>
				<Control>
					<Checkbox checked={many} onChange={setMany}>
						超过一页
					</Checkbox>
				</Control>
				<Control>
					<Checkbox checked={open} onChange={setOpen}>
						打开第一个人的详情
					</Checkbox>
				</Control>
			</Controls>
			<Block padding={16} variant="filled">
				<div className="mx-auto w-full max-w-(--container-page)">
					<List key={`${state}-${many}`} {...props} />
				</div>
			</Block>
		</div>
	);
}

function Empties() {
	return (
		<Block className="overflow-hidden" variant="outlined">
			<Table>
				<TableHeader>
					<TableRow>
						<TableHead>成因</TableHead>
						<TableHead>名单那一列</TableHead>
					</TableRow>
				</TableHeader>
				<TableBody>
					{EMPTIES.map(([name, reason, spec]) => (
						<TableRow key={name}>
							<TableCell className="font-mono text-xs">{name}</TableCell>
							<TableCell className="w-full">
								<List
									outcome={
										reason.kind === "filtered" ||
										reason.kind === "allExcluded" ||
										reason.kind === "unmet"
											? { ...EMPTY_OUTCOME, empty: reason }
											: { order: "unlisted", reason }
									}
									spec={spec}
								/>
							</TableCell>
						</TableRow>
					))}
				</TableBody>
			</Table>
		</Block>
	);
}

function Usage() {
	return (
		<ExampleGrid>
			<Example
				description="每一行左边是选择框，表头那一个全选；选了人，名单下沿浮出一条操作栏，能看已选的人、加入清单、清空。"
				title="挑人"
			>
				<div className="w-full">
					<List outcome={firstOf(OUTCOME, 3)} />
				</div>
			</Example>
			<Example
				description="只有人的条件（职级、学历之类）时没有证据行可画，名单按人排，抬头写「默认顺序」。"
				title="只有人的条件"
			>
				<div className="w-full">
					<List
						outcome={firstOf(PEOPLE_OUTCOME, 3)}
						spec={STATE_PROPS.people.spec}
					/>
				</div>
			</Example>
			<Example
				description="有要读经历的条件时，名单边读边补；行尾是符合程度和分数，排除项拿不准的人另挂一个提醒，不降分。"
				title="正在核验"
			>
				<div className="w-full">
					<List
						outcome={JUDGED_OUTCOME}
						spec={JUDGED_SPEC}
						verification={VERIFYING}
					/>
				</div>
			</Example>
			<Example
				description="有人没读成时，重试只补没读完的人；不想等也可以直接接着看后面的人，不符的人随时能查看。"
				title="没核验完"
			>
				<div className="w-full">
					<List
						outcome={JUDGED_OUTCOME}
						spec={JUDGED_SPEC}
						verification={UNFINISHED}
					/>
				</div>
			</Example>
			<Example
				description="超出加载上限时不静默截断：说清显示了多少、共多少，下一步是加条件缩小范围。"
				title="超出上限"
			>
				<div className="w-full">
					<List outcome={firstOf(OUTCOME, 2, OVER_LIMIT)} />
				</div>
			</Example>
			<Example
				description="没开启 AI 搜索时，空态的下一步是改条件或逐项添加条件，而不是换一种说法。"
				title="没开启 AI 搜索时没有结果"
			>
				<div className="w-full">
					<List
						composer="keyword"
						outcome={EMPTY_OUTCOME}
						spec={KEYWORD_SPEC}
					/>
				</div>
			</Example>
		</ExampleGrid>
	);
}

export function ResultListPage() {
	return (
		<DocPage
			facts={[
				`${Object.keys(STATE_PROPS).length} 种状态`,
				`${EMPTIES.length} 种空态`,
				"选择与加入清单",
			]}
			rules={{
				notes: [
					"没有要读经历的条件时，名单就是检索圈出的全部人；有时名单只列核验后确认留下的人。先后先看分数再看结论，行尾的分数从上到下只降不升。",
					"第二行写这个人凭哪段经历进的名单：第一条命中的主张里最对得上的一段，不止一段时写「等 N 段」、时长写累计；条件名只在条件那一排，不在每一行重复。",
					"行尾的命中标签只在有加分条件时出现：必须的条件名单上人人都命中，几条里命中几条只在有加分条件时因人而异。",
					"整行可点，覆盖层是真链接，支持中键、右键、键盘；选择框和行尾的命中标签压在覆盖层上，不进链接。",
					"选择框一直在；按住 Shift 点选择框连选，Esc 清空已选。批量操作用选择非空时才出现的 Toolbar。",
					`改筛选时旧名单留在原地调到六成；换问题时旧名单撤下，${SKELETON_DELAY / 1000} 秒后换成同形的占位行，表头说在做什么，等过 ${ELAPSED_SHOW_AFTER_MS / 1000} 秒写出秒数。`,
					"列表不静默截断：说明已显示数、总数、排序和加载上限。",
					"核验进行时表头写进度，名单每隔几秒补上新确认的人；不符的人收在「查看 N 人不符」里，点开用同一份列表看。没核验完时「重试未完成」和「接着看」各自可点。",
					"空态成因由检索层判定，这里为每种原因写出结论和下一步；理解失败不是空名单。",
				],
				usage: `<ResultList\n  outcome={outcome}\n  picks={usePicks(turnId, outcome)}\n  spec={spec}\n  turnId={turnId}\n  …\n/>`,
			}}
			sections={[
				{ children: <Playground />, id: "playground", title: "试用名单" },
				{ children: <Empties />, id: "appearance", title: "空态" },
				{ children: <Usage />, id: "usage", title: "使用场景" },
			]}
		/>
	);
}
