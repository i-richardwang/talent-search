import {
	Activity,
	ArrowDown,
	BookOpenCheck,
	BookUser,
	BuildingComplex,
	CalendarClock,
	Check,
	ChevronDown,
	ChevronLeft,
	ChevronRight,
	ChevronsDownUp,
	ChevronsUpDown,
	ChevronUp,
	CircleAlert,
	CircleCheck,
	CircleDashed,
	CircleX,
	Clock,
	CloudAlert,
	Columns2,
	Download,
	Ellipsis,
	ExternalLink,
	Eye,
	EyeOff,
	Factory,
	FileQuestionMark,
	FileText,
	FileUp,
	GitBranch,
	GitMerge,
	GraduationCap,
	Info,
	Kanban,
	Keyboard,
	KeyRound,
	Link,
	List,
	ListChecks,
	ListFilter,
	ListPlus,
	ListRestart,
	LoaderCircle,
	LockKeyhole,
	LogOut,
	type LucideIcon,
	Mail,
	Maximize2,
	MessageCircle,
	MessageSquarePlus,
	MessageSquareText,
	MessageSquareWarning,
	MessagesSquare,
	MoreHorizontal,
	Network,
	PanelLeftClose,
	PanelLeftOpen,
	PanelRightClose,
	PencilLine,
	Phone,
	Play,
	Plug,
	Plus,
	RotateCcwClock,
	RotateCw,
	ScrollText,
	Search,
	SearchX,
	ShieldCheck,
	ShieldMinus,
	ShieldPlus,
	Sparkles,
	Split,
	SquarePen,
	Table,
	Tags,
	TextSearch,
	ThumbsUp,
	Trash,
	TriangleAlert,
	Upload,
	UserCheck,
	UserCog,
	UserRound,
	Users,
	UsersRound,
	UserX,
	X,
} from "lucide-react";
import { Block } from "#/components/ui/block";
import { Button } from "#/components/ui/button";
import { ICON_PRESET, Icon } from "#/components/ui/icon";
import { DocPage } from "../../kit/page";

/** 产品页面使用的全部 lucide 图标及其语义映射；测试会校验该表与页面代码导入一一对应。 */
export const PRODUCT_ICONS: [
	name: string,
	icon: LucideIcon,
	meaning: string,
][] = [
	["LoaderCircle", LoaderCircle, "正在处理，转圈"],
	["SearchX", SearchX, "没有找到匹配的人或词"],
	["BookOpenCheck", BookOpenCheck, "正在读候选人的经历，还没有人确认下来"],
	["UsersRound", UsersRound, "核验后不符的人：一个也没有"],
	["MessageSquareWarning", MessageSquareWarning, "AI 没有整理出搜索条件"],
	["RotateCw", RotateCw, "重试"],
	["CloudAlert", CloudAlert, "这一页没能打开"],
	["ListRestart", ListRestart, "把标签退回重新判定"],
	["EyeOff", EyeOff, "不可见：停用的搜索条件、隐藏的密码"],
	["Download", Download, "下载简历原件"],
	["List", List, "看已选的人"],
	["Check", Check, "已选中的一项；搜索条件的工作内容里算数的一句"],
	["X", X, "关闭、移除、退出；搜索条件的工作内容里不算的一句"],
	[
		"ChevronDown",
		ChevronDown,
		"展开：选项、一次运行的错误、账号菜单、组织树上展开着的一级；抽屉切到下一位",
	],
	["ChevronUp", ChevronUp, "抽屉切到上一位"],
	["SquarePen", SquarePen, "新搜索"],
	["BuildingComplex", BuildingComplex, "关键词里的公司"],
	["Network", Network, "关键词里的部门；改一个账号的数据范围"],
	["Search", Search, "快捷跳转与搜索、在组织树中找组织"],
	["GraduationCap", GraduationCap, "关键词里的学校"],
	["Factory", Factory, "关键词里的行业"],
	["PanelRightClose", PanelRightClose, "收起助手右栏"],
	["Clock", Clock, "关键词里的累计年限"],
	["ListChecks", ListChecks, "示例：一句话里几样要求都要满足"],
	["GitMerge", GitMerge, "示例：两段经历都要有"],
	["ThumbsUp", ThumbsUp, "示例：「最好」是加分项"],
	["Split", Split, "示例：「或者」做过其中一样就行"],
	["RotateCcwClock", RotateCcwClock, "正在看较早的一次结果"],
	["Keyboard", Keyboard, "快捷键列表"],
	["MessageSquareText", MessageSquareText, "最近搜索里的一次 AI 搜索"],
	[
		"MessageSquarePlus",
		MessageSquarePlus,
		"登记联系：记下和外部候选人的一次沟通",
	],
	["Info", Info, "悬停看补充说明，例如清单里这个人最近由谁修改"],
	["TextSearch", TextSearch, "最近搜索里的一次关键词搜索"],
	[
		"PanelLeftOpen",
		PanelLeftOpen,
		"窄屏上打开导航抽屉，宽屏上展开收起的导航栏",
	],
	["PanelLeftClose", PanelLeftClose, "收起导航栏"],
	["MessagesSquare", MessagesSquare, "对话"],
	["Users", Users, "候选人名单"],
	["UserRound", UserRound, "登录账号"],
	["LockKeyhole", LockKeyhole, "登录密码"],
	["BookUser", BookUser, "外部人才库"],
	["ListPlus", ListPlus, "批量加入寻访清单"],
	["Table", Table, "数据"],
	["Tags", Tags, "技能"],
	["Activity", Activity, "任务"],
	["ShieldCheck", ShieldCheck, "审计"],
	["KeyRound", KeyRound, "修改密码、重置一个账号的密码"],
	["Plug", Plug, "访问令牌：把自己的 AI 助手连进来"],
	["Sparkles", Sparkles, "AI 助手：说一句话，整理成待确认的操作"],
	["LogOut", LogOut, "退出登录"],
	["UserCog", UserCog, "账号"],
	["Plus", Plus, "添加：新建一项"],
	["ShieldPlus", ShieldPlus, "把一个账号设为管理员"],
	["ShieldMinus", ShieldMinus, "取消一个账号的管理员"],
	["UserX", UserX, "停用一个账号"],
	["UserCheck", UserCheck, "恢复一个账号"],
	["Play", Play, "立即运行一次任务"],
	["CalendarClock", CalendarClock, "一类任务的运行记录"],
	["ScrollText", ScrollText, "一次运行的日志"],
	["CircleCheck", CircleCheck, "运行成功、账号建好或密码重置好"],
	["CircleX", CircleX, "运行失败"],
	["CircleAlert", CircleAlert, "运行中断"],
	["CircleDashed", CircleDashed, "还没处理到当前版本"],
	["ChevronLeft", ChevronLeft, "上一页"],
	["ChevronRight", ChevronRight, "下一页；组织树上收起着的一级"],
	["Eye", Eye, "查看内容：那一次的结果、显示的密码"],
	["PencilLine", PencilLine, "直接在搜索条件上改的一次"],
	["ListFilter", ListFilter, "AI 回应里的一条搜索条件，点开看它实际要什么"],
	["ArrowDown", ArrowDown, "跳转到对话里最新的一句"],
	["ExternalLink", ExternalLink, "在新页面打开人员档案"],
	["MoreHorizontal", MoreHorizontal, "寻访清单的更多操作"],
	["Ellipsis", Ellipsis, "更多：一行或一组的操作菜单、列不完的其余几条"],
	[
		"TriangleAlert",
		TriangleAlert,
		"需要留意：没有采用的一条要求、没加载出来的搜索记录",
	],
	["FileQuestionMark", FileQuestionMark, "页面不存在"],
	["FileText", FileText, "简历原件"],
	["FileUp", FileUp, "还没有简历导入记录"],
	["Upload", Upload, "上传简历"],
	["Phone", Phone, "候选人电话"],
	["Mail", Mail, "候选人邮箱"],
	["MessageCircle", MessageCircle, "候选人微信"],
	["Link", Link, "复制一条搜索记录的链接；关联已有候选人档案"],
	["Trash", Trash, "删除一条记录或移除成员"],
	["ChevronsUpDown", ChevronsUpDown, "全部展开技能层级树"],
	["ChevronsDownUp", ChevronsDownUp, "全部收起技能层级树"],
	["Columns2", Columns2, "履历与简历原件同屏对照"],
	["GitBranch", GitBranch, "技能词典层级树视图"],
	["Kanban", Kanban, "寻访清单看板视图"],
	["Maximize2", Maximize2, "打开完整双栏个人档案"],
];

const TIERS = Object.entries(ICON_PRESET) as [
	keyof typeof ICON_PRESET,
	number,
][];

function Sizes() {
	return (
		<div className="grid grid-cols-4 gap-3.5 max-md:grid-cols-2">
			{TIERS.map(([tier, px]) => (
				<Block gap={14} key={tier} padding={20} variant="outlined">
					<div className="flex h-12 items-center">
						<Icon icon={SquarePen} size={px} />
					</div>
					<div className="flex flex-col gap-0.5 text-xs">
						<code className="font-medium">{tier}</code>
						<span className="text-fg-tertiary tabular-nums">
							{px}px · 线宽 2
						</span>
					</div>
				</Block>
			))}
			<Block gap={14} padding={20} variant="outlined">
				<div className="flex h-12 items-center gap-1.5 text-sm">
					<Icon icon={RotateCcwClock} />
					较早的一次结果
				</div>
				<div className="flex flex-col gap-0.5 text-xs">
					<code className="font-medium">不传</code>
					<span className="text-fg-tertiary">1em，跟着所在的字号</span>
				</div>
			</Block>
		</div>
	);
}

function Vocabulary() {
	return (
		<div className="grid grid-cols-3 gap-2 max-lg:grid-cols-2 max-md:grid-cols-1">
			{PRODUCT_ICONS.map(([name, icon, meaning]) => (
				<Block
					align="center"
					gap={12}
					horizontal
					key={name}
					padding={12}
					variant="outlined"
				>
					<Icon icon={icon} size={ICON_PRESET.middle} />
					<div className="flex min-w-0 flex-col gap-0.5 text-xs">
						<span className="font-medium">{meaning}</span>
						<code className="text-fg-tertiary">{name}</code>
					</div>
				</Block>
			))}
		</div>
	);
}

function InButtons() {
	return (
		<Block gap={16} padding={20} variant="outlined">
			<div className="flex flex-wrap items-center gap-2">
				<Button icon={ListPlus} type="primary">
					加入清单
				</Button>
				<Button icon={RotateCw}>重试</Button>
			</div>
			<p className="text-fg-secondary text-xs">
				按钮里的图标由按钮按 small 画，和文字之间的距离是按钮令牌里的图文间距。
			</p>
		</Block>
	);
}

export function IconsPage() {
	return (
		<DocPage
			facts={[
				`${TIERS.length} 档预设尺寸`,
				"跟随字号",
				`${PRODUCT_ICONS.length} 个产品图标`,
			]}
			rules={{
				notes: [
					"图标只来自 lucide-react，经 Icon、Button 的 icon 或 ActionIcon 画，不直接写 svg。",
					"一个意思只用一个图标：要表达上面列过的意思，就用上面那个图标。",
					"新的意思先加到这张表里，测试会核对页面代码里的导入。",
					"只有图标的按钮用 ActionIcon，并给 title。",
					"三档照 lobe-ui：small 14、middle 20、large 24。档以外的边长只用 lobehub 用到的几种：12（标签的关闭、下拉的箭头）、16（页头里的小图标、状态图标）、18（列表和命令面板一项前面的图标），不写 10、11、13、15 这类零散的数。",
				],
				usage: `<Icon icon={SquarePen} size="small" />`,
			}}
			sections={[
				{ children: <Sizes />, id: "sizes", title: "尺寸" },
				{ children: <Vocabulary />, id: "vocabulary", title: "产品图标" },
				{ children: <InButtons />, id: "buttons", title: "在按钮里" },
			]}
		/>
	);
}
