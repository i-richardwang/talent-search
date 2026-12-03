import { Plus, Send, Trash } from "lucide-react";
import { useState } from "react";
import { Block } from "#/components/ui/block";
import { Button, type ButtonProps } from "#/components/ui/button";
import { Checkbox } from "#/components/ui/checkbox";
import { Input } from "#/components/ui/input";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "#/components/ui/table";
import { COMPONENT_TIERS } from "../../../shared/tokens/registry";
import { Control, Controls } from "../../kit/controls";
import { DocPage } from "../../kit/page";
import { SizeCell, SizeReading } from "../../kit/readings";
import { Segmented } from "../../kit/segmented";
import { Example, ExampleGrid, Stage } from "../../kit/stage";
import { useTier } from "../../state";

type ButtonType = NonNullable<ButtonProps["type"]>;
type ButtonSize = NonNullable<ButtonProps["size"]>;

const APPEARANCES: [type: ButtonType, label: string][] = [
	["primary", "主要操作"],
	["default", "次要操作"],
	["fill", "柔和填充"],
	["text", "轻量操作"],
	["text-secondary", "行尾的轻量操作"],
];

type Content = "text" | "icon";
type State = "default" | "disabled" | "loading";

function Playground() {
	const sizeTier = useTier("button");
	const [label, setLabel] = useState("新建搜索");
	const [type, setType] = useState<ButtonType>("primary");
	const [content, setContent] = useState<Content>("icon");
	const [state, setState] = useState<State>("default");
	const [danger, setDanger] = useState(false);
	return (
		<div className="flex flex-col gap-4">
			<Controls>
				<Control className="grow" htmlFor="playground-label" label="按钮文字">
					<Input
						id="playground-label"
						onChange={(event) => setLabel(event.target.value)}
						value={label}
					/>
				</Control>
				<Control label="外观">
					<Segmented<ButtonType>
						onChange={setType}
						options={[
							{ label: "主要", value: "primary" },
							{ label: "次要", value: "default" },
							{ label: "填充", value: "fill" },
							{ label: "文字", value: "text" },
							{ label: "次要文字", value: "text-secondary" },
						]}
						value={type}
					/>
				</Control>
				<Control label="内容">
					<Segmented<Content>
						onChange={setContent}
						options={[
							{ label: "只有文字", value: "text" },
							{ label: "带图标", value: "icon" },
						]}
						value={content}
					/>
				</Control>
				<Control label="状态">
					<Segmented<State>
						onChange={setState}
						options={[
							{ label: "默认", value: "default" },
							{ label: "禁用", value: "disabled" },
							{ label: "加载中", value: "loading" },
						]}
						value={state}
					/>
				</Control>
				{type === "primary" && (
					<Control>
						<Checkbox checked={danger} onChange={setDanger}>
							危险
						</Checkbox>
					</Control>
				)}
			</Controls>
			<Stage footer={<SizeReading group="button" tier={sizeTier} />}>
				<Button
					danger={type === "primary" && danger}
					disabled={state === "disabled"}
					icon={content === "icon" ? Plus : undefined}
					loading={state === "loading"}
					size={sizeTier}
					type={type}
				>
					{label}
				</Button>
			</Stage>
		</div>
	);
}

function Appearances() {
	const sizeTier = useTier("button");
	return (
		<Block className="overflow-hidden" variant="outlined">
			<Table>
				<TableHeader>
					<TableRow>
						<TableHead>外观</TableHead>
						<TableHead>默认 · 可交互</TableHead>
						<TableHead>禁用</TableHead>
						<TableHead>加载中</TableHead>
					</TableRow>
				</TableHeader>
				<TableBody>
					{APPEARANCES.map(([type, label]) => (
						<TableRow key={type}>
							<TableCell className="font-mono text-xs">{type}</TableCell>
							<TableCell>
								<Button size={sizeTier} type={type}>
									{label}
								</Button>
							</TableCell>
							<TableCell>
								<Button disabled size={sizeTier} type={type}>
									{label}
								</Button>
							</TableCell>
							<TableCell>
								<Button loading size={sizeTier} type={type}>
									处理中
								</Button>
							</TableCell>
						</TableRow>
					))}
				</TableBody>
			</Table>
		</Block>
	);
}

function SizeRow({ size }: { size: ButtonSize }) {
	const sizeTier = useTier("button");
	return (
		<TableRow data-state={size === sizeTier ? "selected" : undefined}>
			<TableCell>
				<SizeCell group="button" tier={size} />
			</TableCell>
			<TableCell>
				<Button size={size} type="primary">
					新建搜索
				</Button>
			</TableCell>
			<TableCell>
				<Button icon={Plus} size={size} type="primary">
					新建搜索
				</Button>
			</TableCell>
		</TableRow>
	);
}

function Sizes() {
	return (
		<Block className="overflow-hidden" variant="outlined">
			<Table>
				<TableHeader>
					<TableRow>
						<TableHead>尺寸</TableHead>
						<TableHead>文字</TableHead>
						<TableHead>带图标</TableHead>
					</TableRow>
				</TableHeader>
				<TableBody>
					{COMPONENT_TIERS.button.map((size) => (
						<SizeRow key={size} size={size} />
					))}
				</TableBody>
			</Table>
		</Block>
	);
}

function Usage() {
	const save = () => new Promise((done) => window.setTimeout(done, 1200));
	return (
		<ExampleGrid>
			<Example
				description="动作交回 Promise，按钮自己进入加载态，挡住重复点击，有结果后恢复。"
				title="提交与反馈"
			>
				<Button icon={Send} onClick={save} type="primary">
					保存为模板
				</Button>
			</Example>
			<Example
				description="文字写动作；长短不同的两个按钮并排时各按内容取宽。"
				title="文字长度"
			>
				<Button>保存</Button>
				<Button type="primary">保存并开始下一轮搜索</Button>
			</Example>
			<Example
				description="删掉就找不回来的动作，确认框里的那一下用 primary 加 danger。"
				title="不可撤回的动作"
			>
				<Button danger icon={Trash} type="primary">
					确认删除
				</Button>
			</Example>
		</ExampleGrid>
	);
}

export function ButtonPage() {
	const sizeTier = useTier("button");
	return (
		<DocPage
			facts={[
				`${APPEARANCES.length} 种外观`,
				`${COMPONENT_TIERS.button.length} 种尺寸`,
			]}
			rules={{
				notes: [
					"一次动作用 Button；只有图标的按钮用 ActionIcon。",
					"一组按钮里最多一个 primary；不自己改按钮的颜色，确认删除用 primary 加 danger。",
					"表格行尾、并排几个复制钮这类不抢眼的文字按钮用 text-secondary：字是次要色，悬停变成正文色；调用处不写颜色类。",
					"站内跳转用 render 传路由的 <Link>，不写 href。",
					"尺寸用 size，不覆盖高度、圆角和内边距；宽度属于外层布局。",
					"按下去要等结果的动作，onClick 交回它的 Promise，按钮自己停在加载态；加载态由别处的状态决定时才传 loading。",
				],
				usage: `<Button icon={Plus} type="primary">\n  新建搜索\n</Button>`,
			}}
			sections={[
				{
					children: <Playground />,
					id: "playground",
					tag: sizeTier,
					title: "试用按钮",
				},
				{
					children: <Appearances />,
					id: "appearance",
					tag: sizeTier,
					title: "外观与状态",
				},
				{ children: <Sizes />, id: "sizes", title: "尺寸" },
				{ children: <Usage />, id: "usage", title: "使用场景" },
			]}
		/>
	);
}
