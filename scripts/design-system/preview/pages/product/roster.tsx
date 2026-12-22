import { Link } from "@tanstack/react-router";
import { useState } from "react";
import {
	ActionsCell,
	FollowUpCell,
	IntentCell,
	LastTouchedCell,
	NoteCell,
	OwnerCell,
	PersonCell,
	Roster,
	type RosterPerson,
	SelectCell,
	SelectHead,
	StageCell,
	TouchDialog,
	useRowSelection,
} from "#/components/roster-cells";
import {
	FOLLOW_FILTER_OPTIONS,
	INTENT_FILTER_OPTIONS,
	OwnerFilter,
	STAGE_FILTER_OPTIONS,
} from "#/components/roster-filters";
import { Block } from "#/components/ui/block";
import { FilterSelect } from "#/components/ui/filter-button";
import {
	Table,
	TableBody,
	TableHead,
	TableHeader,
	TableRow,
} from "#/components/ui/table";
import { STATUS_FIELD } from "#/kernel/person-status";
import type { MemberStage } from "#/kernel/sourcing-list";
import { candidateSearch } from "#/routes/-lib/candidate-search";
import { DocPage } from "../../kit/page";
import { Stage } from "../../kit/stage";
import { Routed } from "../../routed";
import { SAMPLE_TODAY } from "../../samples/person";

type Row = RosterPerson & {
	role: string;
	lastTouchedAt: string | null;
	note: string;
	stage: MemberStage;
};

const ROWS: Row[] = [
	{
		lastTouchedAt: "2026-11-26",
		name: "周示例",
		nextFollowUpAt: "2026-12-01",
		note: "对平台工程方向兴趣高，已约下周初聊。",
		ownerId: "sample-admin",
		ownerName: "演示管理员",
		ownerProtected: true,
		personId: "T0102",
		role: "示例出行 · 架构师",
		stage: "跟进中",
		talentType: "外部候选人",
		touchIntent: "积极看机会",
	},
	{
		lastTouchedAt: "2026-11-24",
		name: "陆示例",
		nextFollowUpAt: "2026-12-05",
		note: "已约二面，重点考察推理加速落地。",
		ownerId: "colleague-1",
		ownerName: "陈思琪",
		ownerProtected: true,
		personId: "T0103",
		role: "示例智能 · 大模型算法专家",
		stage: "已推荐",
		talentType: "外部候选人",
		touchIntent: "流程中",
	},
	{
		lastTouchedAt: null,
		name: "林示例",
		nextFollowUpAt: null,
		note: "",
		ownerId: null,
		ownerName: "",
		ownerProtected: false,
		personId: "T0101",
		role: "示例云科技 · 资深推荐算法工程师",
		stage: "待评估",
		talentType: "外部候选人",
		touchIntent: "未触达",
	},
	{
		lastTouchedAt: null,
		name: "王示例",
		nextFollowUpAt: null,
		note: "内部转岗意向待确认",
		ownerId: null,
		ownerName: "",
		ownerProtected: false,
		personId: "E0201",
		role: "搜索与推荐基础设施研发部 · 高级工程师",
		stage: "待评估",
		talentType: "在职员工",
		touchIntent: "",
	},
];

function CandidateRoster() {
	const [rows, setRows] = useState(ROWS);
	const [contact, setContact] = useState<RosterPerson | null>(null);
	const selection = useRowSelection(
		"sample",
		rows.map((r) => r.personId),
	);
	return (
		<Roster
			refresh={() => {}}
			saveTouch={async (personId, touch) => {
				setRows((prev) =>
					prev.map((r) =>
						r.personId === personId
							? {
									...r,
									lastTouchedAt: touch.touched,
									nextFollowUpAt: touch.nextFollowUp ?? null,
									note: touch.notes || r.note,
									touchIntent: touch.intent ?? "",
								}
							: r,
					),
				);
				return true;
			}}
			today={SAMPLE_TODAY}
		>
			<Block className="w-full overflow-hidden" variant="outlined">
				<Table aria-label="名单" narrow="stack">
					<TableHeader>
						<TableRow>
							<SelectHead
								ids={rows.map((r) => r.personId)}
								onChange={selection.select}
								picked={selection.picked}
							/>
							<TableHead>候选人</TableHead>
							<TableHead>{STATUS_FIELD.intent}</TableHead>
							<TableHead>{STATUS_FIELD.nextFollowUp}</TableHead>
							<TableHead>{STATUS_FIELD.lastTouched}</TableHead>
							<TableHead>{STATUS_FIELD.owner}</TableHead>
							<TableHead>{STATUS_FIELD.touchNote}</TableHead>
							<TableHead />
						</TableRow>
					</TableHeader>
					<TableBody>
						{rows.map((r) => {
							const checked = selection.picked.includes(r.personId);
							return (
								<TableRow
									data-state={checked ? "selected" : undefined}
									key={r.personId}
								>
									<SelectCell
										checked={checked}
										name={r.name}
										onChange={(next) => selection.toggle(r.personId, next)}
									/>
									<PersonCell
										link={
											<Link search={candidateSearch({})} to="/candidates" />
										}
										name={r.name}
										role={r.role}
									/>
									<IntentCell person={r} />
									<FollowUpCell person={r} />
									<LastTouchedCell date={r.lastTouchedAt} />
									<OwnerCell person={r} />
									<NoteCell label={STATUS_FIELD.touchNote} note={r.note} />
									<ActionsCell contact={() => setContact(r)} person={r} />
								</TableRow>
							);
						})}
					</TableBody>
				</Table>
			</Block>
			{contact && (
				<TouchDialog onClose={() => setContact(null)} person={contact} />
			)}
		</Roster>
	);
}

function ListRoster() {
	const [rows, setRows] = useState(ROWS.slice(0, 2));
	return (
		<Roster refresh={() => {}} today={SAMPLE_TODAY}>
			<Block className="w-full overflow-hidden" variant="outlined">
				<Table aria-label="清单里的人" narrow="stack">
					<TableHeader>
						<TableRow>
							<TableHead>人员</TableHead>
							<TableHead>{STATUS_FIELD.stage}</TableHead>
							<TableHead>{STATUS_FIELD.memberNote}</TableHead>
						</TableRow>
					</TableHeader>
					<TableBody>
						{rows.map((r) => (
							<TableRow key={r.personId}>
								<PersonCell
									link={<Link to="/lists" />}
									name={r.name}
									role={r.role}
								/>
								<StageCell
									onChange={(stage) =>
										setRows((prev) =>
											prev.map((p) =>
												p.personId === r.personId ? { ...p, stage } : p,
											),
										)
									}
									stage={r.stage}
								/>
								<NoteCell
									editor="陈思琪"
									label={STATUS_FIELD.memberNote}
									note={r.note}
								/>
							</TableRow>
						))}
					</TableBody>
				</Table>
			</Block>
		</Roster>
	);
}

function Filters() {
	const [owner, setOwner] = useState<string>();
	const [intent, setIntent] = useState("");
	const [follow, setFollow] = useState("");
	const [stage, setStage] = useState("");
	return (
		<Stage>
			<div className="flex flex-wrap items-center gap-2">
				<OwnerFilter
					onChange={setOwner}
					owners={[{ id: "colleague-1", name: "陈思琪" }]}
					value={owner}
				/>
				<FilterSelect
					label={STATUS_FIELD.intent}
					onChange={setIntent}
					options={INTENT_FILTER_OPTIONS}
					value={intent}
				/>
				<FilterSelect
					label={STATUS_FIELD.nextFollowUp}
					onChange={setFollow}
					options={FOLLOW_FILTER_OPTIONS}
					value={follow}
				/>
				<FilterSelect
					label={STATUS_FIELD.stage}
					onChange={setStage}
					options={STAGE_FILTER_OPTIONS}
					value={stage}
				/>
			</div>
		</Stage>
	);
}

export function RosterPage() {
	return (
		<Routed url="/candidates">
			<DocPage
				facts={[
					"外部人才库、寻访清单、我的跟进共用一套格子",
					"一行定高",
					"格名取自 STATUS_FIELD",
				]}
				rules={{
					notes: [
						"同一种格子在三张表里是同一个组件；表头、筛选的维度名和详情里的属性名是同一个字。",
						"一行定高：名字下面那一行总占着，日期、备注都只写一行，一行写不下截断、悬停看全文。",
						"求职意向、下次跟进、跟进人只属于外部候选人，员工这几格空着；行尾的「登记联系」对员工停用，不空着。",
						"能改的取值画成 ValueTrigger：改意向、改下次跟进都是登记一次今天的联系；没有维护权限时只写取值。",
						"颜色只给今天要动手的事：下次跟进逾期红、今天到期琥珀；意向、阶段、跟进人中性。",
						"跟进人写人名，是当前账号写「我」，没人写「未分配」；换人从这一格的菜单里做。",
					],
					usage: `<Roster today={today} saveTouch={save} refresh={refresh}>\n  <Table>…\n    <PersonCell name={name} role={role} link={<Link … />} />\n    <IntentCell person={person} />\n    <FollowUpCell person={person} />\n    <OwnerCell person={person} />\n    <ActionsCell person={person} contact={open} />\n  </Table>\n</Roster>`,
				}}
				sections={[
					{
						children: <CandidateRoster />,
						id: "candidates",
						title: "外部人才库的名单",
					},
					{ children: <ListRoster />, id: "list", title: "清单的名单" },
					{ children: <Filters />, id: "filters", title: "名单上方的筛选" },
				]}
			/>
		</Routed>
	);
}
