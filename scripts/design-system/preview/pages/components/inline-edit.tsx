import { useState } from "react";
import { InlineEdit } from "#/components/ui/inline-edit";
import { DocPage } from "../../kit/page";
import { Stage } from "../../kit/stage";

function Playground() {
	const [title, setTitle] = useState("AI 基础设施负责人");
	const [brief, setBrief] = useState(
		"负责大模型推理引擎与分布式训练平台建设。",
	);
	return (
		<Stage
			footer={
				<>
					<span>悬停显露编辑底色与铅笔提示</span>
					<span>回车保存，Esc 取消</span>
				</>
			}
		>
			<div className="flex w-full max-w-md flex-col gap-3">
				<InlineEdit
					ariaLabel="编辑标题"
					onSave={setTitle}
					textClassName="font-medium text-base"
					value={title}
				/>
				<InlineEdit
					allowEmpty
					ariaLabel="编辑说明"
					multiline
					onSave={setBrief}
					placeholder="点击补充说明…"
					textClassName="text-sm text-fg-secondary"
					value={brief}
				/>
			</div>
		</Stage>
	);
}

export function InlineEditPage() {
	return (
		<DocPage
			facts={["单行与多行就地编辑", "输入法组字安全", "零弹窗打断"]}
			rules={{
				notes: [
					"标题、简介、备注等轻字段优先使用就地编辑，不必弹出完整对话框。",
					"多行模式支持 ⌘+Enter 保存、Esc 取消。",
				],
				usage: `<InlineEdit
  ariaLabel="编辑清单名称"
  value={name}
  onSave={saveName}
/>`,
			}}
			sections={[
				{ children: <Playground />, id: "playground", title: "交互示例" },
			]}
		/>
	);
}
