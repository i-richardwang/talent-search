import {
	EllipsisIcon,
	MessageSquareTextIcon,
	PanelLeftOpenIcon,
	PencilIcon,
	PlusIcon,
	SearchIcon,
	XIcon,
} from "lucide-react";
import { useState } from "react";
import { ActionIcon } from "#/components/ui/action-icon";
import {
	AppContent,
	AppHome,
	AppLayout,
	AppNav,
	AppNavDrawer,
	AppNavHeader,
	AppNavIdentity,
	DetailBack,
	DetailClose,
	NavHeader,
	NavHeaderTitle,
	WorkspaceSplit,
} from "#/components/ui/app-layout";
import { Avatar } from "#/components/ui/avatar";
import { Block } from "#/components/ui/block";
import { Button } from "#/components/ui/button";
import { NavGroup, NavGroups, NavItem } from "#/components/ui/nav-item";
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
import { Segmented } from "../../kit/segmented";
import { Example, ExampleGrid, Stage } from "../../kit/stage";
import { stay } from "../../kit/stay";

type Columns = "list" | "detail";

function Nav() {
	const [open, setOpen] = useState(["recent"]);
	const [all, setAll] = useState(false);
	return (
		<>
			<AppNavHeader
				actions={
					<ActionIcon
						size="header"
						title="快捷跳转与搜索"
						icon={SearchIcon}
						tooltipProps={{ hotkey: "mod+k" }}
					/>
				}
			>
				<AppNavIdentity
					avatar={<Avatar seed="hr_user" size={28} />}
					name="招聘同事"
				/>
			</AppNavHeader>
			<div className="mt-px flex flex-col px-1">
				<NavItem active href="#home" icon={PlusIcon} onClick={stay}>
					新搜索
				</NavItem>
			</div>
			<NavGroups onValueChange={setOpen} value={open}>
				<NavGroup title="最近搜索" value="recent">
					<NavItem
						href="#recent"
						icon={MessageSquareTextIcon}
						iconSize="small"
						onClick={stay}
					>
						做过推荐系统的算法工程师
					</NavItem>
					<NavItem
						icon={EllipsisIcon}
						onClick={() => setAll(true)}
						render={<button type="button" />}
					>
						更多
					</NavItem>
					<AppNavDrawer
						anchored
						onClose={() => setAll(false)}
						open={all}
						title="全部搜索记录"
					>
						<RecentRows />
					</AppNavDrawer>
				</NavGroup>
			</NavGroups>
		</>
	);
}

function RecentRows() {
	return (
		<div className="flex flex-col gap-px px-1 py-px">
			{[
				"做过推荐系统的算法工程师",
				"支付风控 / 学校 B",
				"推荐系统 · 某甲科技",
			].map((label) => (
				<NavItem
					href="#recent"
					icon={MessageSquareTextIcon}
					iconSize="small"
					key={label}
					onClick={stay}
				>
					{label}
				</NavItem>
			))}
		</div>
	);
}

function Playground() {
	const [columns, setColumns] = useState<Columns>("detail");
	const [width, setWidth] = useState(360);
	return (
		<div className="flex flex-col gap-4">
			<Controls>
				<Control label="内容卡片">
					<Segmented<Columns>
						onChange={setColumns}
						options={[
							{ label: "只有列表", value: "list" },
							{ label: "打开详情", value: "detail" },
						]}
						value={columns}
					/>
				</Control>
			</Controls>
			<Stage
				className="items-stretch p-0"
				footer={
					<span>
						导航栏默认 280px、拖动 240–400px，窄于 lg
						不常驻；卡片里每一栏顶上一条 NavHeader
					</span>
				}
			>
				<AppLayout className="h-112">
					<AppNav aria-label="示例导航">
						<Nav />
					</AppNav>
					<AppContent>
						<WorkspaceSplit
							detail={
								columns === "detail" && (
									<>
										<NavHeader
											left={
												<>
													<DetailBack
														onClick={() => setColumns("list")}
														title="返回名单"
													/>
													<NavHeaderTitle as="h2">候选人 A</NavHeaderTitle>
												</>
											}
											right={<DetailClose onClick={() => setColumns("list")} />}
										/>
										<p className="px-4 text-fg-secondary text-sm">
											工作区窄于 880px 时这一栏占满，关闭换成左边的返回。
										</p>
									</>
								)
							}
							label="人员详情"
							size={{
								fallback: 360,
								max: 480,
								min: 280,
								onChange: setWidth,
								width,
							}}
						>
							<NavHeader
								left={<NavHeaderTitle as="h2">名单</NavHeaderTitle>}
								right={<Button size="small">选择</Button>}
							/>
							<p className="px-4 text-fg-secondary text-sm">
								这一栏的内容自己决定滚动。
							</p>
						</WorkspaceSplit>
					</AppContent>
				</AppLayout>
			</Stage>
		</div>
	);
}

function Headers() {
	return (
		<Block className="overflow-hidden" variant="outlined">
			<Table>
				<TableHeader>
					<TableRow>
						<TableHead>插槽</TableHead>
						<TableHead className="w-full">NavHeader</TableHead>
					</TableRow>
				</TableHeader>
				<TableBody>
					<TableRow>
						<TableCell className="font-mono text-xs">left</TableCell>
						<TableCell>
							<Block padding={0} variant="outlined">
								<NavHeader
									left={<NavHeaderTitle as="h2">任务</NavHeaderTitle>}
								/>
							</Block>
						</TableCell>
					</TableRow>
					<TableRow>
						<TableCell className="font-mono text-xs">left · right</TableCell>
						<TableCell>
							<Block padding={0} variant="outlined">
								<NavHeader
									left={
										<>
											<ActionIcon
												aria-label="打开导航"
												icon={PanelLeftOpenIcon}
												size="header"
												title="打开导航"
											/>
											<NavHeaderTitle as="h2">
												找做过推荐系统的算法工程师
											</NavHeaderTitle>
										</>
									}
									right={<Button size="small">对话</Button>}
								/>
							</Block>
						</TableCell>
					</TableRow>
					<TableRow>
						<TableCell className="font-mono text-xs">窄栏</TableCell>
						<TableCell>
							<div className="max-w-80">
								<Block padding={0} variant="outlined">
									<NavHeader
										left={
											<>
												<ActionIcon
													aria-label="打开导航"
													icon={PanelLeftOpenIcon}
													size="header"
													title="打开导航"
												/>
												<NavHeaderTitle as="h2">
													大模型与推荐算法 Tech Lead
												</NavHeaderTitle>
											</>
										}
										right={
											<>
												<ActionIcon
													icon={PencilIcon}
													size="header"
													title="编辑清单"
												/>
												<Button type="primary">前往关联搜索</Button>
											</>
										}
									/>
								</Block>
							</div>
						</TableCell>
					</TableRow>
					<TableRow>
						<TableCell className="font-mono text-xs">
							left · children · right
						</TableCell>
						<TableCell>
							<Block padding={0} variant="outlined">
								<NavHeader
									left={<NavHeaderTitle as="h2">标签</NavHeaderTitle>}
									right={
										<ActionIcon aria-label="关闭" icon={XIcon} size="header" />
									}
								>
									<span className="text-fg-secondary text-sm">
										中间一段占满剩下的宽
									</span>
								</NavHeader>
							</Block>
						</TableCell>
					</TableRow>
				</TableBody>
			</Table>
		</Block>
	);
}

function Usage() {
	return (
		<ExampleGrid>
			<Example
				description="导航栏顶上是当前账号：方形头像、名字和向下的箭头，整行是打开账号菜单的按钮，悬停出底；名字太长省略。"
				title="导航栏的当前账号"
			>
				<div className="flex w-nav flex-col gap-2 bg-canvas">
					<AppNavHeader
						toggle={
							<ActionIcon
								size="header"
								title="快捷跳转与搜索"
								icon={SearchIcon}
								tooltipProps={{ hotkey: "mod+k" }}
							/>
						}
					>
						<AppNavIdentity
							avatar={<Avatar seed="hr_user" size={28} />}
							name="招聘同事"
						/>
					</AppNavHeader>
					<AppNavHeader
						toggle={
							<ActionIcon
								size="header"
								title="快捷跳转与搜索"
								icon={SearchIcon}
								tooltipProps={{ hotkey: "mod+k" }}
							/>
						}
					>
						<AppNavIdentity
							avatar={<Avatar seed="admin" size={28} />}
							name="一个很长很长的显示名称会在这里省略"
						/>
					</AppNavHeader>
				</div>
			</Example>
			<Example
				description="侧栏的页头和主栏的等高；主栏的标题是这一屏的 h1，侧栏的用 h2。"
				title="侧栏的页头"
			>
				<Block className="w-full" padding={0} variant="outlined">
					<NavHeader left={<NavHeaderTitle as="h2">对话</NavHeaderTitle>} />
				</Block>
			</Example>
			<Example
				description="从左边滑出、和导航栏同一块画布的一栏，顶上一行是标题和关闭钮。窄屏的导航、导航里「更多」打开的全部记录都用它。不在导航栏里打开时贴着窗口左边、盖背板；试用区里导航栏的「更多」演示从导航栏右缘滑出的那一种。"
				title="贴左边的抽屉"
			>
				<DrawerDemo />
			</Example>
			<Example
				description="首页那一屏：比卡片暗半档的底，页头浮在顶上；问句和输入面落在中线上，下面接着最近搜索或起步的例子。"
				title="首页"
			>
				<Block
					className="flex h-80 w-full overflow-hidden"
					padding={0}
					variant="outlined"
				>
					<AppHome
						header={<NavHeader />}
						input={
							<Block className="h-24" variant="outlined">
								<span className="text-fg-tertiary text-sm">输入面</span>
							</Block>
						}
						title="想找什么样的人？"
					>
						<p className="m-0 text-fg-tertiary text-sm">下面接着的内容</p>
					</AppHome>
				</Block>
			</Example>
		</ExampleGrid>
	);
}

function DrawerDemo() {
	const [open, setOpen] = useState(false);
	return (
		<>
			<Button onClick={() => setOpen(true)}>打开抽屉</Button>
			<AppNavDrawer
				onClose={() => setOpen(false)}
				open={open}
				title="全部搜索记录"
			>
				<RecentRows />
			</AppNavDrawer>
		</>
	);
}

export function AppLayoutPage() {
	return (
		<DocPage
			facts={["导航栏与内容卡片", "页头三个插槽", "贴左边的抽屉", "首页"]}
			rules={{
				notes: [
					"每一屏都画在 AppContent 的卡片里；导航栏落在画布上，不描边。",
					"导航栏 lg 以上常驻，右边缘拖动调宽（240–400px，默认 280px），可以收起到 0 宽；lg 以下不渲染，同一份内容由使用方放进左边的抽屉。",
					"收起导航栏的开关放在 AppNavHeader 的 toggle 里，平时藏着，指针进入导航栏才出现；导航栏收起后开关挪到主栏页头的左端。",
					"导航栏左上角是当前账号（AppNavIdentity，头像用 Avatar，按用户名生成），点开账号菜单：修改密码、退出登录。导航栏底部不另放账号。",
					"卡片自己不滚动：卡片里的每一栏各自决定滚动归谁。",
					"每一栏顶上一条 NavHeader，高度读 --nav-header-height；标题用 NavHeaderTitle，主栏是 h1，侧栏是 h2。",
					"宽度不够时 left 让：标题截断，left 里放不下的在自己的格里裁掉，不会画到 right 的动作底下；right 的动作以图标按钮为主，宽度不变。",
					"列表加详情用 WorkspaceSplit：工作区 880px 起并排，窄了详情占满；给 size 时侧栏可以拖宽，它的边就是两栏之间的竖线，不另画面。",
					"从左边滑出的一栏用 AppNavDrawer：和导航栏同一块画布，给 title 时顶上一行是标题和关闭钮；不给时由内容自己出头部（窄屏的导航：导航栏顶上那一行里收起开关那一格换成关闭钮）。",
					"导航栏里打开的 AppNavDrawer 传 anchored：它从导航栏右缘滑出、盖在卡片上，没有背板，点别处不收起，Esc 或关闭钮收起。",
					"首页那一屏用 AppHome：页头浮在顶上不占高，问句、输入面和下面的内容排成一列；放得下时整列上下居中、输入面靠近中线，有待办或清单时设置 dashboard，从顶上排起。",
				],
				usage: `<AppLayout>\n  <AppNav aria-label="导航">\n    <AppNavHeader toggle={<ToggleNavButton />}>\n      <AccountMenu user={user} />\n    </AppNavHeader>\n  </AppNav>\n  <AppContent>\n    <NavHeader left={<NavHeaderTitle>任务</NavHeaderTitle>} />\n  </AppContent>\n</AppLayout>`,
			}}
			sections={[
				{ children: <Playground />, id: "playground", title: "试用应用外壳" },
				{ children: <Headers />, id: "appearance", title: "页头的排法" },
				{ children: <Usage />, id: "usage", title: "使用场景" },
			]}
		/>
	);
}
