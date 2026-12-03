import { useState } from "react";
import { Block } from "#/components/ui/block";
import { Checkbox } from "#/components/ui/checkbox";
import { DatePicker } from "#/components/ui/date-picker";
import { Form } from "#/components/ui/form";
import type { InputSize } from "#/components/ui/input";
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
import { SizeCell } from "../../kit/readings";
import { Segmented } from "../../kit/segmented";
import { Example, ExampleGrid, Stage } from "../../kit/stage";
import { useTier } from "../../state";

type Picker = "date" | "month";

const RANGE = {
	date: { max: "2027-06-30", min: "2026-12-03" },
	month: { max: "2026-12", min: "2019-01" },
} as const;

function Playground() {
	const size = useTier("input");
	const [picker, setPicker] = useState<Picker>("date");
	const [limited, setLimited] = useState(false);
	const [disabled, setDisabled] = useState(false);
	const [values, setValues] = useState<Record<Picker, string | null>>({
		date: "2026-12-08",
		month: "2022-06",
	});
	const value = values[picker];
	return (
		<div className="flex flex-col gap-4">
			<Controls>
				<Control label="按什么选">
					<Segmented<Picker>
						onChange={setPicker}
						options={[
							{ label: "按日", value: "date" },
							{ label: "按月", value: "month" },
						]}
						value={picker}
					/>
				</Control>
				<Control>
					<Checkbox checked={limited} onChange={setLimited}>
						限定范围
					</Checkbox>
				</Control>
				<Control>
					<Checkbox checked={disabled} onChange={setDisabled}>
						禁用
					</Checkbox>
				</Control>
			</Controls>
			<Stage
				footer={
					<>
						<span className="font-mono">{size}</span>
						<span>取值 {value ?? "null"}</span>
						{limited && (
							<span>
								{RANGE[picker].min} 至 {RANGE[picker].max}
							</span>
						)}
					</>
				}
			>
				<div className="w-full max-w-60">
					<DatePicker
						aria-label="日期"
						disabled={disabled}
						key={picker}
						max={limited ? RANGE[picker].max : undefined}
						min={limited ? RANGE[picker].min : undefined}
						onChange={(next) => setValues({ ...values, [picker]: next })}
						picker={picker}
						size={size}
						value={value}
					/>
				</div>
			</Stage>
		</div>
	);
}

function SizeRow({ size }: { size: InputSize }) {
	const [value, setValue] = useState<string | null>("2026-12-08");
	return (
		<TableRow>
			<TableCell>
				<SizeCell group="input" tier={size} />
			</TableCell>
			<TableCell>
				<div className="w-48">
					<DatePicker
						aria-label="日期"
						onChange={setValue}
						size={size}
						value={value}
					/>
				</div>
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
						<TableHead>样子</TableHead>
					</TableRow>
				</TableHeader>
				<TableBody>
					{COMPONENT_TIERS.input.map((size) => (
						<SizeRow key={size} size={size} />
					))}
				</TableBody>
			</Table>
		</Block>
	);
}

function Usage() {
	const [follow, setFollow] = useState<string | null>(null);
	const [cell, setCell] = useState<string | null>("2026-12-05");
	const [start, setStart] = useState<string | null>("2022-06");
	const [end, setEnd] = useState<string | null>(null);
	const [current, setCurrent] = useState(true);
	return (
		<ExampleGrid>
			<Example
				description="下次跟进不早于今天：min 之前的日子点不了，「今天」在范围外时也点不了。"
				title="下次跟进日"
			>
				<Form.Field label="下次跟进" layout="vertical">
					<DatePicker min="2026-12-03" onChange={setFollow} value={follow} />
				</Form.Field>
			</Example>
			<Example
				description='名单一格里的下次跟进：variant="text" 的触发器就是那个日期本身，悬停铺底，没有外框、日历图标和清空。'
				title="名单里的一格"
			>
				<DatePicker
					format={(day) =>
						`${Number(day.slice(5, 7))}月${Number(day.slice(8))}日`
					}
					min="2026-12-03"
					onChange={setCell}
					value={cell}
					variant="text"
				/>
			</Example>
			<Example
				description="简历上的任职起止按月选；仍在职勾「至今」，月份收起不填。"
				title="任职起止"
			>
				<div className="grid w-full grid-cols-2 gap-3">
					<Form.Field label="开始" layout="vertical">
						<DatePicker onChange={setStart} picker="month" value={start} />
					</Form.Field>
					<Form.Field label="结束" layout="vertical">
						<div className="flex items-center gap-3">
							<DatePicker
								className="min-w-0 flex-1"
								disabled={current}
								min={start ?? undefined}
								onChange={setEnd}
								picker="month"
								value={current ? null : end}
							/>
							<Checkbox
								checked={current}
								className="shrink-0"
								onChange={setCurrent}
							>
								至今
							</Checkbox>
						</div>
					</Form.Field>
				</div>
			</Example>
		</ExampleGrid>
	);
}

export function DatePickerPage() {
	return (
		<DocPage
			facts={[
				"按日与按月两种",
				"触发器与 Input 同高，弹层与 Popover 同样子",
				"日格 27 高、1.5 倍宽",
			]}
			rules={{
				notes: [
					"日期都用 DatePicker，不用浏览器自带的日期框：自带的弹层是英文的，各浏览器长得也不一样。",
					"取值是字符串：按日 YYYY-MM-DD，按月 YYYY-MM，没选是 null；min、max 用同一种写法。",
					"有值时悬停出清空。",
					"面板里方向键挪一格，PageUp / PageDown 翻月（按月时翻年），加 Shift 翻年，Enter 选中，Esc 收起。",
					"宽度属于外层布局；尺寸用 size，和同一行的 Input 用同一档。",
					'名单的一格里用 variant="text"：触发器画成 ValueTrigger，用 format 写成名单上的样子。',
				],
				usage: `<DatePicker\n  min={today}\n  onChange={setFollowUp}\n  value={followUp}\n/>`,
			}}
			sections={[
				{ children: <Playground />, id: "playground", title: "试用日期选择" },
				{ children: <Sizes />, id: "sizes", title: "尺寸" },
				{ children: <Usage />, id: "usage", title: "使用场景" },
			]}
		/>
	);
}
