import { useState } from "react";
import { Block } from "#/components/ui/block";
import { Checkbox } from "#/components/ui/checkbox";
import { EditableText } from "#/components/ui/editable-text";
import type { InputSize } from "#/components/ui/input";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "#/components/ui/table";
import { toast } from "#/components/ui/toast";
import { COMPONENT_TIERS } from "../../../shared/tokens/registry";
import { Control, Controls } from "../../kit/controls";
import { DocPage } from "../../kit/page";
import { SizeCell } from "../../kit/readings";
import { Example, ExampleGrid, Stage } from "../../kit/stage";
import { useTier } from "../../state";

function Playground() {
	const size = useTier("input");
	const [multiline, setMultiline] = useState(false);
	const [value, setValue] = useState("大模型推理平台负责人");
	return (
		<div className="flex flex-col gap-4">
			<Controls>
				<Control>
					<Checkbox checked={multiline} onChange={setMultiline}>
						多行
					</Checkbox>
				</Control>
			</Controls>
			<Stage
				footer={
					<>
						<span className="font-mono">{size}</span>
						<span>回车保存，Esc 放弃</span>
					</>
				}
			>
				<div className="w-full max-w-md">
					<EditableText
						aria-label="标题"
						key={String(multiline)}
						multiline={multiline}
						onChangeEnd={setValue}
						size={size}
						value={value}
					/>
				</div>
			</Stage>
		</div>
	);
}

function SizeRow({ size }: { size: InputSize }) {
	const [value, setValue] = useState("寻访清单名称");
	return (
		<TableRow>
			<TableCell>
				<SizeCell group="input" tier={size} />
			</TableCell>
			<TableCell>
				<div className="w-64">
					<EditableText
						aria-label="名称"
						onChangeEnd={setValue}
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

/** 等一会儿再给结果，像一次请求。 */
const later = (settle: () => void) =>
	new Promise<void>((resolve, reject) =>
		setTimeout(() => {
			try {
				settle();
				resolve();
			} catch (error) {
				reject(error);
			}
		}, 600),
	);

function Usage() {
	const [name, setName] = useState("大模型与推荐算法 Tech Lead");
	const [brief, setBrief] = useState("");
	return (
		<ExampleGrid>
			<Example
				description="名称是一行，用大一档；字重由外层的标题给。保存时等请求完成再收起；名称不能空，删空时保存不可用。"
				title="清单名称"
			>
				<h2 className="w-full font-semibold">
					<EditableText
						aria-label="清单名称"
						maxLength={80}
						onChangeEnd={(next) => later(() => setName(next))}
						required
						size="large"
						value={name}
					/>
				</h2>
			</Example>
			<Example
				description="这里每次保存都失败：提示由调用处的 toast 给，改好的字和焦点留在输入框里，可以再按回车，或者 Esc 放弃。"
				title="没存上"
			>
				<EditableText
					aria-label="清单备注"
					maxLength={500}
					multiline
					onChangeEnd={() =>
						later(() => {
							toast.error("清单更新失败，请刷新后重试");
							throw new Error("没存上");
						})
					}
					placeholder="添加备注"
					value="二面后约了下周三再聊"
				/>
			</Example>
			<Example
				description="说明可以空着，空着时显示占位的字；多行时 Shift+Enter 换行。"
				title="岗位说明"
			>
				<EditableText
					aria-label="岗位说明"
					maxLength={500}
					multiline
					onChangeEnd={setBrief}
					placeholder="补充岗位说明、核心画像或寻访目标"
					size="middle"
					value={brief}
				/>
			</Example>
		</ExampleGrid>
	);
}

export function EditableTextPage() {
	return (
		<DocPage
			facts={[
				"字和铅笔按钮，点铅笔就地改",
				"高度、字号与同档 Input 一致",
				"改过才出现重置和保存",
				"没存上留在输入框里",
			]}
			rules={{
				notes: [
					"名称、说明这类一段字的属性就地改，不另弹对话框。",
					"回车或点保存才提交，Esc 放弃；离开输入框不保存也不收起，改到一半的字不会丢。",
					"字号由 size 定，调用处不另写字号；字重、颜色由外层的标题或段落给。",
					"onChangeEnd 只在改过时调用；返回 Promise 时等它完成再收起。没存上就 reject：字和焦点留在输入框里，提示由调用处的 toast 给，组件不另报。",
					"不能存空的字（例如清单名称）传 required：只剩空白时保存不可用，回车不提交。",
				],
				usage: `<EditableText\n  aria-label="清单名称"\n  onChangeEnd={saveName}\n  size="large"\n  value={name}\n/>`,
			}}
			sections={[
				{ children: <Playground />, id: "playground", title: "试用就地编辑" },
				{ children: <Sizes />, id: "sizes", title: "尺寸" },
				{ children: <Usage />, id: "usage", title: "使用场景" },
			]}
		/>
	);
}
