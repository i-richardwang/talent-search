import { useState } from "react";
import { Checkbox } from "#/components/ui/checkbox";
import { Text } from "#/components/ui/text";
import { Upload, UploadDropZone } from "#/components/ui/upload";
import { Control, Controls } from "../../kit/controls";
import { DocPage } from "../../kit/page";
import { Example, ExampleGrid, Stage } from "../../kit/stage";

function Playground() {
	const [disabled, setDisabled] = useState(false);
	const [files, setFiles] = useState<File[]>(() => [
		new File(["synthetic".repeat(400)], "候选人简历-示例.pdf", {
			type: "application/pdf",
		}),
	]);
	const [notice, setNotice] = useState("");

	return (
		<div className="flex flex-col gap-4">
			<Controls>
				<Control>
					<Checkbox checked={disabled} onChange={setDisabled}>
						禁用
					</Checkbox>
				</Control>
			</Controls>
			<Stage footer={<span>{notice || `已选 ${files.length} 个文件`}</span>}>
				<div className="w-full max-w-md">
					<Upload
						accept="application/pdf,.pdf"
						description="支持多选或拖拽 PDF，每份不超过 20 MB"
						disabled={disabled}
						files={files}
						maxBytes={20 * 1024 * 1024}
						multiple
						onFiles={(added) => {
							setNotice("");
							setFiles((prev) => [...prev, ...added]);
						}}
						onReject={setNotice}
						onRemove={(index) =>
							setFiles((prev) => prev.filter((_, i) => i !== index))
						}
						title="上传候选人简历"
					/>
				</div>
			</Stage>
		</div>
	);
}

function Usage() {
	return (
		<ExampleGrid>
			<Example description="未选择文件时的默认拖拽上传区。" title="默认空态">
				<Upload
					accept="application/pdf,.pdf"
					description="点击选择或拖拽 PDF 文件到此处"
					onFiles={() => {}}
					title="上传候选人简历"
				/>
			</Example>
			<Example
				description="提交过程中保持禁用，防止重复添加。"
				title="上传中禁用"
			>
				<Upload
					accept="application/pdf,.pdf"
					description="正在提交，请稍候"
					disabled
					files={[
						new File(["synthetic"], "张示例-2026.pdf", {
							type: "application/pdf",
						}),
					]}
					onFiles={() => {}}
					title="上传候选人简历"
				/>
			</Example>
		</ExampleGrid>
	);
}

/** 人才池整页都能拖进简历：拖着文件进来时铺一层主色虚线框，说松手会传到哪里。 */
function DropZone() {
	const [names, setNames] = useState<string[]>([]);
	return (
		<Stage
			footer={
				<span>
					{names.length
						? `收到：${names.join("、")}`
						: "拖一个文件到这块里试试"}
				</span>
			}
		>
			<UploadDropZone
				aria-label="人才池"
				className="flex h-48 w-full items-center justify-center rounded-lg"
				hint="松开即可上传到「技术中心储备池」"
				onFiles={(files) => setNames(files.map((file) => file.name))}
			>
				<Text type="secondary">这里是一页名单</Text>
			</UploadDropZone>
		</Stage>
	);
}

export function UploadPage() {
	return (
		<DocPage
			facts={["点击与拖拽", "已选文件列表", "体积与格式校验"]}
			rules={{
				notes: [
					"上传文件使用 Upload 拖拽区，不把原生 type='file' 塞进单行 Input。",
					"边框、底色和悬停态只读语义令牌，拖入文件时切到主色淡底与主色虚线边。",
					"已选文件按列表行展示文件名、体积与逐个移除操作，并在选入时自动去重与校验格式和大小。",
					"整页都能拖进文件时用 UploadDropZone 包住这一页：只在拖着文件进来时出现覆盖层，hint 写松手后传到哪里；不能传时给 disabled。",
				],
				usage: `<Upload\n  accept="application/pdf,.pdf"\n  files={files}\n  multiple\n  onFiles={(added) => setFiles((prev) => [...prev, ...added])}\n  onRemove={(index) => setFiles((prev) => prev.filter((_, i) => i !== index))}\n/>`,
			}}
			sections={[
				{ children: <Playground />, id: "playground", title: "试用文件上传" },
				{ children: <DropZone />, id: "drop-zone", title: "整页拖入" },
				{ children: <Usage />, id: "usage", title: "使用场景" },
			]}
		/>
	);
}
