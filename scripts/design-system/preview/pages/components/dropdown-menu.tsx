import {
	CheckIcon,
	Ellipsis,
	HashIcon,
	LinkIcon,
	TrashIcon,
} from "lucide-react";
import { type ReactElement, type ReactNode, useState } from "react";
import { MODES, type Mode } from "#/capabilities/search/condition";
import { MODE_NAME } from "#/capabilities/search/condition-label";
import type { QueryCondition } from "#/capabilities/search/query";
import { ActionIcon } from "#/components/ui/action-icon";
import { Block } from "#/components/ui/block";
import { Button } from "#/components/ui/button";
import { Checkbox } from "#/components/ui/checkbox";
import {
	type DropdownItem,
	DropdownMenuHeader,
	DropdownMenuItemContent,
	DropdownMenuItemDesc,
	DropdownMenuItemExtra,
	DropdownMenuItemIcon,
	DropdownMenuItemLabel,
	DropdownMenuItemLabelGroup,
	DropdownMenuPopup,
	DropdownMenuPortal,
	DropdownMenuPositioner,
	DropdownMenuRadioGroup,
	DropdownMenuRadioItemIndicator,
	DropdownMenuRadioItemPrimitive,
	DropdownMenuRoot,
	DropdownMenuSubmenuArrow,
	DropdownMenuSubmenuRoot,
	DropdownMenuSubmenuTrigger,
	DropdownMenuTrigger,
	renderDropdownMenuItems,
} from "#/components/ui/dropdown-menu";
import { Icon } from "#/components/ui/icon";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "#/components/ui/table";
import { QueryChips } from "#/routes/s/$turnId/-components/query-chips";
import { Control, Controls } from "../../kit/controls";
import { DocPage } from "../../kit/page";
import { Example, ExampleGrid, Stage } from "../../kit/stage";
import { asQuery, RECOMMEND } from "../../samples/conditions";

function Menu({
	children,
	trigger,
}: {
	children: ReactNode;
	trigger: ReactElement;
}) {
	return (
		<DropdownMenuRoot>
			<DropdownMenuTrigger>{trigger}</DropdownMenuTrigger>
			<DropdownMenuPortal>
				<DropdownMenuPositioner>
					<DropdownMenuPopup>{children}</DropdownMenuPopup>
				</DropdownMenuPositioner>
			</DropdownMenuPortal>
		</DropdownMenuRoot>
	);
}

function ModeItems({
	hint,
	mode,
	onModeChange,
}: {
	hint?: (mode: Mode) => string;
	mode: Mode;
	onModeChange: (mode: Mode) => void;
}) {
	return (
		<DropdownMenuRadioGroup
			onValueChange={(next) => onModeChange(next as Mode)}
			value={mode}
		>
			{MODES.map((value) => (
				<DropdownMenuRadioItemPrimitive
					key={value}
					label={MODE_NAME[value]}
					value={value}
				>
					<DropdownMenuItemContent>
						<DropdownMenuItemIcon>
							<DropdownMenuRadioItemIndicator>
								<Icon icon={CheckIcon} />
							</DropdownMenuRadioItemIndicator>
						</DropdownMenuItemIcon>
						<DropdownMenuItemLabelGroup>
							<DropdownMenuItemLabel>{MODE_NAME[value]}</DropdownMenuItemLabel>
							{hint && (
								<DropdownMenuItemDesc>{hint(value)}</DropdownMenuItemDesc>
							)}
						</DropdownMenuItemLabelGroup>
					</DropdownMenuItemContent>
				</DropdownMenuRadioItemPrimitive>
			))}
		</DropdownMenuRadioGroup>
	);
}

function Playground() {
	const [radio, setRadio] = useState(true);
	const [header, setHeader] = useState(false);
	const [desc, setDesc] = useState(true);
	const [group, setGroup] = useState(true);
	const [mode, setMode] = useState<Mode>("must");
	const [on, setOn] = useState(true);
	const [picked, setPicked] = useState<string | null>(null);
	const part = (label: string) => ({
		key: label,
		label,
		onClick: () => setPicked(label),
	});
	// items 首项恒为分隔线，无单选项时通过 slice(1) 去掉以避免菜单以分隔线开头
	const items: DropdownItem[] = [
		...(group
			? [
					{ type: "divider" as const },
					{
						children: [part("去掉「Java」"), part("去掉「Go」")],
						label: "任一满足即可",
						type: "group" as const,
					},
				]
			: []),
		{ type: "divider" },
		{
			checked: on,
			key: "on",
			label: "启用",
			onCheckedChange: setOn,
			type: "switch",
		},
		{
			danger: true,
			key: "delete",
			label: "删除条件",
			onClick: () => setPicked("删除条件"),
		},
	];
	return (
		<div className="flex flex-col gap-4">
			<Controls>
				<Control>
					<Checkbox checked={radio} onChange={setRadio}>
						单选项
					</Checkbox>
				</Control>
				<Control>
					<Checkbox checked={desc} disabled={!radio} onChange={setDesc}>
						说明行
					</Checkbox>
				</Control>
				<Control>
					<Checkbox checked={header} onChange={setHeader}>
						说明栏
					</Checkbox>
				</Control>
				<Control>
					<Checkbox checked={group} onChange={setGroup}>
						分组
					</Checkbox>
				</Control>
			</Controls>
			<Stage
				footer={
					<>
						<span>强度 {MODE_NAME[mode]}</span>
						<span>{on ? "已启用" : "已停用"}</span>
						<span>上一次点的是 {picked ?? "（还没有）"}</span>
					</>
				}
			>
				<Menu trigger={<Button size="small">Java 或 Go</Button>}>
					{header && (
						<DropdownMenuHeader className="max-w-64 text-fg-secondary text-xs">
							说明栏在菜单最上面，写这个菜单作用的对象现在是什么状态。
						</DropdownMenuHeader>
					)}
					{radio && (
						<ModeItems
							hint={
								desc
									? (value) => `选「${MODE_NAME[value]}」时的一行说明`
									: undefined
							}
							mode={mode}
							onModeChange={setMode}
						/>
					)}
					{renderDropdownMenuItems(radio ? items : items.slice(1), {
						reserveIconSpace: radio,
					})}
				</Menu>
			</Stage>
		</div>
	);
}

function ItemRow({
	children,
	code,
	name,
}: {
	children: ReactNode;
	code: string;
	name: string;
}) {
	return (
		<TableRow>
			<TableCell className="font-mono text-xs">{name}</TableCell>
			<TableCell className="font-mono text-fg-secondary text-xs">
				{code}
			</TableCell>
			<TableCell>
				<Menu trigger={<Button size="small">打开菜单</Button>}>{children}</Menu>
			</TableCell>
		</TableRow>
	);
}

function SwitchRow() {
	const [on, setOn] = useState(true);
	return (
		<ItemRow code={`{ type: "switch", checked }`} name="switch">
			{renderDropdownMenuItems([
				{
					checked: on,
					key: "on",
					label: "启用",
					onCheckedChange: setOn,
					type: "switch",
				},
			])}
		</ItemRow>
	);
}

function SubmenuRow() {
	const [count, setCount] = useState("5");
	return (
		<ItemRow code="DropdownMenuSubmenuRoot" name="submenu">
			<DropdownMenuSubmenuRoot>
				<DropdownMenuSubmenuTrigger label="显示">
					<DropdownMenuItemContent>
						<DropdownMenuItemIcon>
							<Icon icon={HashIcon} />
						</DropdownMenuItemIcon>
						<DropdownMenuItemLabel>显示</DropdownMenuItemLabel>
						<DropdownMenuItemExtra>{count}</DropdownMenuItemExtra>
						<DropdownMenuSubmenuArrow />
					</DropdownMenuItemContent>
				</DropdownMenuSubmenuTrigger>
				<DropdownMenuPortal>
					<DropdownMenuPositioner submenu>
						<DropdownMenuPopup>
							<DropdownMenuRadioGroup
								onValueChange={(next) => setCount(String(next))}
								value={count}
							>
								{["5", "10", "15", "20"].map((n) => (
									<DropdownMenuRadioItemPrimitive
										key={n}
										label={`${n} 条`}
										value={n}
									>
										<DropdownMenuItemContent>
											<DropdownMenuItemIcon>
												<DropdownMenuRadioItemIndicator>
													<Icon icon={CheckIcon} />
												</DropdownMenuRadioItemIndicator>
											</DropdownMenuItemIcon>
											<DropdownMenuItemLabel>{n} 条</DropdownMenuItemLabel>
										</DropdownMenuItemContent>
									</DropdownMenuRadioItemPrimitive>
								))}
							</DropdownMenuRadioGroup>
						</DropdownMenuPopup>
					</DropdownMenuPositioner>
				</DropdownMenuPortal>
			</DropdownMenuSubmenuRoot>
		</ItemRow>
	);
}

function RadioRow() {
	const [mode, setMode] = useState<Mode>("boost");
	return (
		<ItemRow code="DropdownMenuRadioGroup" name="radio">
			<ModeItems mode={mode} onModeChange={setMode} />
		</ItemRow>
	);
}

function LabeledRadioRow() {
	const [intent, setIntent] = useState("开放可聊");
	return (
		<ItemRow code={`{ type: "radio", label, options }`} name="radio · label">
			{renderDropdownMenuItems([
				{
					label: "陈思琪 近期在跟进",
					onValueChange: setIntent,
					options: [
						{ label: "开放可聊", value: "开放可聊" },
						{ label: "积极看机会", value: "积极看机会" },
					],
					type: "radio",
					value: intent,
				},
			])}
		</ItemRow>
	);
}

function ItemTypes() {
	return (
		<Block className="overflow-hidden" variant="outlined">
			<Table>
				<TableHeader>
					<TableRow>
						<TableHead>项的类型</TableHead>
						<TableHead>写法</TableHead>
						<TableHead>示例</TableHead>
					</TableRow>
				</TableHeader>
				<TableBody>
					<ItemRow code="{ key, label, onClick }" name="item">
						{renderDropdownMenuItems([
							{ key: "copy", label: "复制搜索条件" },
							{ key: "share", label: "复制搜索链接" },
						])}
					</ItemRow>
					<ItemRow code="{ danger: true }" name="item · danger">
						{renderDropdownMenuItems([
							{ key: "copy", label: "复制搜索条件" },
							{ danger: true, key: "delete", label: "删除条件" },
						])}
					</ItemRow>
					<ItemRow code="{ icon }" name="item · icon">
						{renderDropdownMenuItems([
							{ icon: LinkIcon, key: "copy", label: "复制链接" },
							{ danger: true, icon: TrashIcon, key: "delete", label: "删除" },
						])}
					</ItemRow>
					<ItemRow code="{ disabled: true }" name="item · disabled">
						{renderDropdownMenuItems([
							{ key: "claim", label: "认领" },
							{ disabled: true, key: "collect", label: "加入清单" },
						])}
					</ItemRow>
					<ItemRow code={`{ type: "divider" }`} name="divider">
						{renderDropdownMenuItems([
							{ key: "copy", label: "复制搜索条件" },
							{ type: "divider" },
							{ danger: true, key: "delete", label: "删除条件" },
						])}
					</ItemRow>
					<ItemRow code={`{ type: "group", label, children }`} name="group">
						{renderDropdownMenuItems([
							{
								children: [
									{ key: "java", label: "去掉「Java」" },
									{ key: "go", label: "去掉「Go」" },
								],
								label: "任一满足即可",
								type: "group",
							},
						])}
					</ItemRow>
					<SwitchRow />
					<RadioRow />
					<LabeledRadioRow />
					<SubmenuRow />
				</TableBody>
			</Table>
		</Block>
	);
}

function ConditionMenu() {
	const [conditions, setConditions] = useState<QueryCondition[]>(
		asQuery([{ ...RECOMMEND, off: "user" }]),
	);
	return <QueryChips conditions={conditions} onChange={setConditions} />;
}

function Usage() {
	return (
		<ExampleGrid>
			<Example
				description="几选一的强度用单选项；有开关状态的选项用开关项，不用两句交替的文案表示开和关。"
				title="搜索条件"
			>
				<ConditionMenu />
			</Example>
			<Example
				description="收起的次要动作放进菜单，危险项放最后并用分隔线隔开。"
				title="更多操作"
			>
				<Menu trigger={<ActionIcon aria-label="更多操作" icon={Ellipsis} />}>
					{renderDropdownMenuItems([
						{ key: "copy", label: "复制搜索条件" },
						{ key: "share", label: "复制搜索链接" },
						{ type: "divider" },
						{ danger: true, key: "delete", label: "删除这次搜索" },
					])}
				</Menu>
			</Example>
		</ExampleGrid>
	);
}

export function DropdownMenuPage() {
	return (
		<DocPage
			facts={["单选项", "开关项", "子菜单", "可带说明栏"]}
			rules={{
				notes: [
					'菜单开关用开关项（type: "switch"），不能用两句交替的文案代替状态。',
					"几选一的项用 DropdownMenuRadioGroup，和其余项同在一个菜单时给 renderDropdownMenuItems 传 reserveIconSpace，让文字对齐。",
					"危险项用 danger，放在最后并用 divider 隔开。",
					'一次勾好几项用勾选项（type: "checkbox"），几选一的一组也可以写成 type: "radio"；两种都在图标位上画勾，点了菜单不收起。点不了的项给 disabled。几选一的一组上方要先说一句时给 label。',
					"项可以带 icon；有一项带图标，其余项自动留出图标位。",
					"一项下面还有一层选择时用子菜单：那一项行尾写当前值（DropdownMenuItemExtra）和小三角，子菜单贴着它的右边打开。",
					"用原子件拼：Root › Trigger + Portal › Positioner › Popup；显示标签、键盘和触控行为要人工检查。",
					'弹层默认和触发器左边对齐；行尾、栏尾的触发器给 Positioner 传 align="end"，菜单往里展开。',
					"触发器是单个按钮组件，属性合进这个按钮，不另包一层。",
				],
				usage: `<DropdownMenuRoot>\n  <DropdownMenuTrigger>\n    <Button>名单操作</Button>\n  </DropdownMenuTrigger>\n  <DropdownMenuPortal>\n    <DropdownMenuPositioner>\n      <DropdownMenuPopup>\n        {renderDropdownMenuItems([\n          { key: "share", label: "复制搜索链接", onClick },\n          { checked, key: "on", label: "启用", onCheckedChange, type: "switch" },\n        ])}\n      </DropdownMenuPopup>\n    </DropdownMenuPositioner>\n  </DropdownMenuPortal>\n</DropdownMenuRoot>`,
			}}
			sections={[
				{ children: <Playground />, id: "playground", title: "试用下拉菜单" },
				{ children: <ItemTypes />, id: "items", title: "项的类型" },
				{ children: <Usage />, id: "usage", title: "使用场景" },
			]}
		/>
	);
}
