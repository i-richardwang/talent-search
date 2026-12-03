import { MoreHorizontalIcon, SearchX } from "lucide-react";
import { useState } from "react";
import { ActionIcon } from "#/components/ui/action-icon";
import { Block } from "#/components/ui/block";
import { Button } from "#/components/ui/button";
import { Checkbox } from "#/components/ui/checkbox";
import { Empty } from "#/components/ui/empty";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "#/components/ui/table";
import { Tag } from "#/components/ui/tag";
import { TextLink } from "#/components/ui/text-link";
import { ListSurface } from "#/routes/-components/admin-page";
import { Control, Controls } from "../../kit/controls";
import { DocPage } from "../../kit/page";
import { Example, ExampleGrid, Stage } from "../../kit/stage";

/** 合成的候选人名单。 */
const PEOPLE = [
	{ id: "0123", department: "数据平台部", skill: "推荐系统", years: 6 },
	{ id: "0456", department: "基础架构部", skill: "Kubernetes", years: 4.5 },
	{ id: "0789", department: "增长产品部", skill: "用户增长", years: 3 },
	{ id: "1012", department: "搜索技术部", skill: "检索排序", years: 5 },
	{ id: "1345", department: "安全平台部", skill: "风控策略", years: 2 },
	{ id: "1678", department: "商业化部", skill: "广告投放", years: 7 },
];

type Person = (typeof PEOPLE)[number];

const SHOWN = 3;

function PeopleHeader() {
	return (
		<TableHeader>
			<TableRow>
				<TableHead>候选人</TableHead>
				<TableHead>部门</TableHead>
				<TableHead>技能</TableHead>
				<TableHead className="text-end">累计年限</TableHead>
			</TableRow>
		</TableHeader>
	);
}

function PeopleRow({
	onOpen,
	person,
	selected,
}: {
	onOpen?: (id: string) => void;
	person: Person;
	selected?: boolean;
}) {
	const open = onOpen && (() => onOpen(person.id));
	return (
		<TableRow data-state={selected ? "selected" : undefined} onActivate={open}>
			<TableCell cellSlot="title" className="whitespace-nowrap">
				{open ? (
					<TextLink
						href={`#person-${person.id}`}
						onClick={(event) => {
							event.preventDefault();
							open();
						}}
						tabIndex={-1}
					>
						Talent {person.id}
					</TextLink>
				) : (
					`Talent ${person.id}`
				)}
			</TableCell>
			<TableCell cellLabel="部门" className="text-fg-secondary">
				{person.department}
			</TableCell>
			<TableCell cellLabel="技能">
				<Tag size="small">{person.skill}</Tag>
			</TableCell>
			<TableCell
				cellLabel="累计年限"
				className="whitespace-nowrap text-end tabular-nums"
			>
				{person.years} 年
			</TableCell>
		</TableRow>
	);
}

function PeopleBody({
	current,
	onOpen,
}: {
	current?: string;
	onOpen?: (id: string) => void;
}) {
	return (
		<TableBody>
			{PEOPLE.slice(0, SHOWN).map((person) => (
				<PeopleRow
					key={person.id}
					onOpen={onOpen}
					person={person}
					selected={person.id === current}
				/>
			))}
		</TableBody>
	);
}

function Playground() {
	const [footer, setFooter] = useState(true);
	const [clickable, setClickable] = useState(true);
	const [loading, setLoading] = useState(false);
	const [empty, setEmpty] = useState(false);
	const [current, setCurrent] = useState<string | undefined>("0123");
	return (
		<div className="flex flex-col gap-4">
			<Controls>
				<Control>
					<Checkbox checked={footer} onChange={setFooter}>
						表脚
					</Checkbox>
				</Control>
				<Control>
					<Checkbox checked={clickable} onChange={setClickable}>
						整行可点
					</Checkbox>
				</Control>
				<Control>
					<Checkbox checked={loading} onChange={setLoading}>
						加载中
					</Checkbox>
				</Control>
				<Control>
					<Checkbox checked={empty} onChange={setEmpty}>
						没有结果
					</Checkbox>
				</Control>
			</Controls>
			<Stage
				className="items-stretch"
				footer={
					<>
						<span>{empty ? "0" : SHOWN} 人</span>
						<span>正在看：{current ? `Talent ${current}` : "无"}</span>
					</>
				}
			>
				<ListSurface busy={loading}>
					{empty ? (
						<Empty
							description="去掉一条搜索条件，或换一个说法再搜。"
							icon={SearchX}
							title="人才库里没有同时满足这些条件的人"
						/>
					) : (
						<Table
							inert={loading}
							footer={footer ? `共 ${SHOWN} 人，按匹配程度排序` : undefined}
						>
							<PeopleHeader />
							<PeopleBody
								current={current}
								onOpen={clickable ? setCurrent : undefined}
							/>
						</Table>
					)}
				</ListSurface>
			</Stage>
		</div>
	);
}

function Appearances() {
	return (
		<Block className="overflow-hidden" variant="outlined">
			<Table footer="表脚：和表同一块面，写已显示数、总数与排序。">
				<TableHeader>
					<TableRow>
						<TableHead>状态</TableHead>
						<TableHead>写法</TableHead>
						<TableHead>说明</TableHead>
					</TableRow>
				</TableHeader>
				<TableBody>
					<TableRow>
						<TableCell className="font-mono text-xs">default</TableCell>
						<TableCell className="font-mono text-fg-secondary text-xs">
							&lt;TableRow&gt;
						</TableCell>
						<TableCell>常态行；指针移上来时整行换底色。</TableCell>
					</TableRow>
					<TableRow data-state="selected">
						<TableCell className="font-mono text-xs">selected</TableCell>
						<TableCell className="font-mono text-fg-secondary text-xs">
							data-state="selected"
						</TableCell>
						<TableCell>正在看的那一行，用主色一侧的底。</TableCell>
					</TableRow>
					<TableRow onActivate={() => {}}>
						<TableCell className="font-mono text-xs" cellSlot="title">
							clickable
						</TableCell>
						<TableCell className="font-mono text-fg-secondary text-xs">
							onActivate=&#123;…&#125;
						</TableCell>
						<TableCell>
							整行可点：指针变手形；Tab 到这一行出内侧焦点框，回车、空格打开。
						</TableCell>
					</TableRow>
					<TableRow>
						<TableCell className="font-mono text-xs">footer</TableCell>
						<TableCell className="font-mono text-fg-secondary text-xs">
							footer=&#123;…&#125;
						</TableCell>
						<TableCell>表下的一条，见本表底部。</TableCell>
					</TableRow>
				</TableBody>
			</Table>
		</Block>
	);
}

function WaitingForResults() {
	return (
		<ListSurface busy>
			<Table inert>
				<PeopleHeader />
				<PeopleBody />
			</Table>
		</ListSurface>
	);
}

function NarrowCards() {
	const [current, setCurrent] = useState("0456");
	const [picked, setPicked] = useState(["0123"]);
	const shown = PEOPLE.slice(0, SHOWN);
	return (
		<Block className="w-full max-w-96 overflow-hidden" variant="outlined">
			<Table narrow="stack">
				<TableHeader>
					<TableRow>
						<TableHead cellSlot="select">
							<Checkbox
								aria-label="选择本页候选人"
								checked={picked.length === shown.length}
								indeterminate={
									picked.length > 0 && picked.length < shown.length
								}
								onChange={(checked) =>
									setPicked(checked ? shown.map((one) => one.id) : [])
								}
							/>
						</TableHead>
						<TableHead>候选人</TableHead>
						<TableHead>部门</TableHead>
						<TableHead>技能</TableHead>
						<TableHead />
					</TableRow>
				</TableHeader>
				<TableBody>
					{shown.map((person) => (
						<TableRow
							data-state={
								picked.includes(person.id) || person.id === current
									? "selected"
									: undefined
							}
							key={person.id}
							onActivate={() => setCurrent(person.id)}
						>
							<TableCell cellSlot="select">
								<Checkbox
									aria-label={`选择 Talent ${person.id}`}
									checked={picked.includes(person.id)}
									onChange={(checked) =>
										setPicked((now) =>
											checked
												? [...now, person.id]
												: now.filter((id) => id !== person.id),
										)
									}
								/>
							</TableCell>
							<TableCell cellSlot="title">Talent {person.id}</TableCell>
							<TableCell cellLabel="部门" className="text-fg-secondary">
								{person.department}
							</TableCell>
							<TableCell cellLabel="技能">
								<Tag size="small">{person.skill}</Tag>
							</TableCell>
							<TableCell cellSlot="extra">
								<ActionIcon
									icon={MoreHorizontalIcon}
									size="small"
									title="更多操作"
								/>
							</TableCell>
						</TableRow>
					))}
				</TableBody>
			</Table>
		</Block>
	);
}

function TaskTable() {
	const [page, setPage] = useState(1);
	const runs = [
		["同步", "成功", "12 秒"],
		["解析", "成功", "4 分 10 秒"],
		["整理", "等待中", "—"],
	];
	return (
		<Block className="w-full overflow-hidden" variant="outlined">
			<Table
				footer={
					<div className="flex items-center justify-between gap-3">
						<span className="text-fg-tertiary text-xs tabular-nums">
							第 {page} / 3 页，共 9 次运行
						</span>
						<div className="flex gap-1">
							<Button
								disabled={page === 1}
								onClick={() => setPage(page - 1)}
								size="small"
							>
								上一页
							</Button>
							<Button
								disabled={page === 3}
								onClick={() => setPage(page + 1)}
								size="small"
							>
								下一页
							</Button>
						</div>
					</div>
				}
			>
				<TableHeader>
					<TableRow>
						<TableHead>任务</TableHead>
						<TableHead>结果</TableHead>
						<TableHead className="text-end">用时</TableHead>
					</TableRow>
				</TableHeader>
				<TableBody>
					{runs.map(([task, state, time]) => (
						<TableRow key={task}>
							<TableCell>{task}</TableCell>
							<TableCell>{state}</TableCell>
							<TableCell className="text-end tabular-nums">{time}</TableCell>
						</TableRow>
					))}
				</TableBody>
			</Table>
		</Block>
	);
}

function PeopleList() {
	const [current, setCurrent] = useState("0123");
	return (
		<Block className="w-full overflow-hidden" variant="outlined">
			<Table>
				<PeopleHeader />
				<PeopleBody current={current} onOpen={setCurrent} />
			</Table>
		</Block>
	);
}

function Usage() {
	return (
		<ExampleGrid>
			<Example
				description="整行点开详情；名字那格是真链接，中键、右键也能用。正在看的那一行选中。"
				title="候选人名单"
			>
				<PeopleList />
			</Example>
			<Example
				description="管理页的表在服务端翻页，表脚写第几页和整张表的总数。"
				title="运行记录"
			>
				<TaskTable />
			</Example>
			<Example
				description="没有结果时不画空表，换成 Empty，说清问题和下一步。"
				title="空表"
			>
				<Block className="w-full" variant="outlined">
					<Empty
						description="换一个技能词再搜。"
						icon={SearchX}
						title="没有找到用过这个技能的人"
					/>
				</Block>
			</Example>
		</ExampleGrid>
	);
}

export function TablePage() {
	return (
		<DocPage
			facts={["选中行", "整行可点", "等待更新", "窄宽卡片", "表脚"]}
			rules={{
				notes: [
					"表用 Table，放在一块描边的 Block 里，表脚在表下；圆角和外框归那块面。",
					"表里不画线：表头是一条浅底，表体行间没有线，悬停出底。",
					"空表用 Empty，说明当前问题和可执行的下一步。",
					'通往详情的是整行：TableRow 的 onActivate。名字那格标 cellSlot="title"，里面仍是一个真链接（tabIndex -1），中键、右键、新标签页也能用。',
					"格里的按钮、链接、勾选框点下去归它们自己，不会触发整行。",
					"已加载的管理列表等待更新时，用 ListSurface 标记等待，保留表格或空态与页码。暂停旧表和分页动作，翻页控件保留焦点。",
					'勾选列的表头和每行那一格标 cellSlot="select"：列宽收到方框那么宽，方框在格里居中，调用处不写宽度。',
					'narrow="stack" 的表在不到 600px 宽时一行排成一段：外框就是装着表的那块面，段与段之间一道线，段本身不画框。',
					'每段第一行是勾选框、名字（cellSlot="title"）和行尾动作（cellSlot="extra"），这三种格不写格名；其余每格写 cellLabel，左边格名、右边值。',
					"短列（名字、数、日期）不折行，留一列长文字吃掉剩下的宽度：能折行的给 w-full；一行定高、写不下就截断的给 TableCell 的 fill（一张表只给一列），它不把表撑宽，行尾的动作总在眼前。",
					"选中行用 TableRow 的 data-state，不加额外的选中装饰；要多选时才有勾选列。",
					"列表不静默截断：多于一页时表脚写这一页是第几到第几行、总数和翻页；只有一页时行都在眼前，不另写总数。",
				],
				usage: `<Block className="overflow-hidden" variant="outlined">\n  <Table footer="共 3 人，按匹配程度排序" narrow="stack">\n    <TableHeader>\n      <TableRow>\n        <TableHead>候选人</TableHead>\n        <TableHead>部门</TableHead>\n      </TableRow>\n    </TableHeader>\n    <TableBody>\n      <TableRow data-state="selected" onActivate={open}>\n        <TableCell cellSlot="title">\n          <TextLink render={<Link {...detail} />} tabIndex={-1}>Talent 0123</TextLink>\n        </TableCell>\n        <TableCell cellLabel="部门">数据平台部</TableCell>\n      </TableRow>\n    </TableBody>\n  </Table>\n</Block>`,
			}}
			sections={[
				{
					children: <Playground />,
					id: "playground",
					title: "试用表格",
				},
				{
					children: <Appearances />,
					id: "appearance",
					title: "行的状态",
				},
				{
					children: <WaitingForResults />,
					id: "loading",
					title: "等待更新",
				},
				{
					children: <NarrowCards />,
					id: "narrow",
					title: "窄宽卡片",
				},
				{ children: <Usage />, id: "usage", title: "使用场景" },
			]}
		/>
	);
}
