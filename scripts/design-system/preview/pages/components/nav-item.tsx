import {
	ActivityIcon,
	EllipsisIcon,
	MessageSquareTextIcon,
	ShieldCheckIcon,
	TableIcon,
	TagsIcon,
	TextSearchIcon,
	UserCogIcon,
} from "lucide-react";
import { Fragment, useState } from "react";
import { ActionIcon } from "#/components/ui/action-icon";
import { Block } from "#/components/ui/block";
import { Checkbox } from "#/components/ui/checkbox";
import { Divider } from "#/components/ui/divider";
import {
	NavGroup,
	NavGroups,
	NavItem,
	NavSection,
} from "#/components/ui/nav-item";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "#/components/ui/table";
import { Control, Controls } from "../../kit/controls";
import { DocPage } from "../../kit/page";
import { Example, ExampleGrid, Stage } from "../../kit/stage";
import { stay } from "../../kit/stay";

function More({ label }: { label: string }) {
	return (
		<ActionIcon
			aria-label={`「${label}」的更多操作`}
			icon={EllipsisIcon}
			size="small"
		/>
	);
}

function Playground() {
	const [active, setActive] = useState(true);
	const [actions, setActions] = useState(true);
	const label = "找做过推荐系统的算法工程师，最好在大厂待过三年以上";
	return (
		<div className="flex flex-col gap-4">
			<Controls>
				<Control>
					<Checkbox checked={active} onChange={setActive}>
						当前项
					</Checkbox>
				</Control>
				<Control>
					<Checkbox checked={actions} onChange={setActions}>
						行尾动作
					</Checkbox>
				</Control>
			</Controls>
			<Stage
				footer={
					<span className="font-mono">
						{[active && "active", actions && "actions"]
							.filter(Boolean)
							.join(" · ") || "默认"}
					</span>
				}
			>
				<div className="w-nav bg-canvas px-1 py-2">
					<NavItem
						actions={actions && <More label={label} />}
						active={active}
						href="#recent"
						icon={MessageSquareTextIcon}
						iconSize="small"
						onClick={stay}
					>
						{label}
					</NavItem>
				</div>
			</Stage>
		</div>
	);
}

const LOOKS: [name: string, note: string, active: boolean, actions: boolean][] =
	[
		["默认", "没有底，悬停出底", false, false],
		["active", "当前所在的一项：有底，图标和字换成正文色", true, false],
		[
			"actions",
			"行尾动作在指针进入这一行、焦点落到动作上或它的菜单开着时出现，标题在它底下渐隐",
			false,
			true,
		],
	];

function Looks() {
	return (
		<Block className="overflow-hidden" variant="outlined">
			<Table>
				<TableHeader>
					<TableRow>
						<TableHead>状态</TableHead>
						<TableHead>导航项</TableHead>
						<TableHead>说明</TableHead>
					</TableRow>
				</TableHeader>
				<TableBody>
					{LOOKS.map(([name, note, active, actions]) => (
						<TableRow key={name}>
							<TableCell className="font-mono text-xs">{name}</TableCell>
							<TableCell>
								<div className="w-nav bg-canvas p-1">
									<NavItem
										actions={actions && <More label="支付风控 / 学校 B" />}
										active={active}
										href="#item"
										icon={TextSearchIcon}
										onClick={stay}
									>
										支付风控 / 学校 B
									</NavItem>
								</div>
							</TableCell>
							<TableCell className="text-fg-secondary text-xs">
								{note}
							</TableCell>
						</TableRow>
					))}
				</TableBody>
			</Table>
		</Block>
	);
}

function Usage() {
	const [current, setCurrent] = useState("tasks");
	const [open, setOpen] = useState<string[]>(["recent"]);
	const sections = [
		{
			title: "人才目录",
			items: [
				{ icon: TableIcon, key: "data", label: "人员总库" },
				{ icon: TagsIcon, key: "terms", label: "技能词典" },
			],
		},
		{
			title: "系统管理",
			items: [
				{ icon: ActivityIcon, key: "tasks", label: "任务" },
				{ icon: ShieldCheckIcon, key: "audit", label: "审计" },
				{ icon: UserCogIcon, key: "accounts", label: "账号" },
			],
		},
	];
	return (
		<ExampleGrid>
			<Example
				description="最近搜索一行一条记录：小图标说是 AI 搜索还是关键词搜索，行尾的「…」画在链接外。列不完时最后一行是「更多」。组名整行可点，收起或展开。"
				title="最近搜索"
			>
				<div className="w-nav bg-canvas p-1">
					<NavGroups onValueChange={setOpen} value={open}>
						<NavGroup title="最近搜索" value="recent">
							<NavItem
								actions={<More label="找做过支付风控、学校 B 毕业的" />}
								href="#recent-1"
								icon={MessageSquareTextIcon}
								iconSize="small"
								onClick={stay}
							>
								找做过支付风控、学校 B 毕业的
							</NavItem>
							<NavItem
								actions={<More label="做过增长的产品经理" />}
								href="#recent-working"
								icon={MessageSquareTextIcon}
								iconSize="small"
								loading
								onClick={stay}
							>
								做过增长的产品经理
							</NavItem>
							<NavItem
								actions={<More label="推荐系统 · 某甲科技" />}
								href="#recent-2"
								icon={TextSearchIcon}
								iconSize="small"
								onClick={stay}
							>
								推荐系统 · 某甲科技
							</NavItem>
							<NavItem icon={EllipsisIcon} render={<button type="button" />}>
								更多
							</NavItem>
						</NavGroup>
					</NavGroups>
				</div>
			</Example>
			<Example
				description="侧栏底部按用途分组，系统管理仅管理员可见。选一个入口可查看当前页状态。"
				title="底部导航"
			>
				<div className="w-nav bg-canvas p-1">
					{sections.map(({ title, items }) => (
						<Fragment key={title}>
							<Divider className="my-2" />
							<NavSection title={title}>
								{items.map((item) => (
									<NavItem
										active={item.key === current}
										href={`#${item.key}`}
										icon={item.icon}
										key={item.key}
										onClick={(event) => {
											event.preventDefault();
											setCurrent(item.key);
										}}
									>
										{item.label}
									</NavItem>
								))}
							</NavSection>
						</Fragment>
					))}
				</div>
			</Example>
		</ExampleGrid>
	);
}

export function NavItemPage() {
	return (
		<DocPage
			facts={["当前项", "行尾动作", "可收起的分组"]}
			rules={{
				notes: [
					"一项就是一条真链接：render 传路由的 <Link>，中键、右键和键盘都能用。",
					"当前所在的一项给 active，不另加选中装饰。",
					"行尾的动作放 actions，画在链接外；链接里不嵌别的动作。平时透明也不接指针，指针进入这一行、键盘焦点落到动作上或它的菜单开着时出现。",
					'不去别处、只打开什么的一行（「更多」）传 render={<button type="button" />}。',
					"这一行说的那件事还在进行（一次搜索 AI 还在处理）给 loading：图标的位置换成转着的圈，做完换回图标。",
					"标题一行放不下就截断，指针停在被截断的标题上时提示完整的一行。",
					"固定分组用 NavSection；可折叠分组用 NavGroup，放在 NavGroups 内：组名整行可点、收起或展开，展开着哪几组（value）由使用方记住。",
					'一长串同类的记录（最近搜索）给 iconSize="small"；几个固定入口用缺省尺寸。',
				],
				usage: `<NavGroups value={open} onValueChange={setOpen}>\n  <NavGroup value="recent" title="最近搜索">\n    <NavItem icon={TextSearchIcon} iconSize="small" render={<Link to="/s/$turnId" params={params} />}>\n      推荐系统 · 某甲科技\n    </NavItem>\n  </NavGroup>\n</NavGroups>`,
			}}
			sections={[
				{ children: <Playground />, id: "playground", title: "试用导航项" },
				{ children: <Looks />, id: "appearance", title: "状态" },
				{ children: <Usage />, id: "usage", title: "使用场景" },
			]}
		/>
	);
}
