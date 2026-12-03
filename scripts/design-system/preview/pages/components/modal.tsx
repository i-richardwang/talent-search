import { DownloadIcon, TrashIcon } from "lucide-react";
import { useState } from "react";
import { Block } from "#/components/ui/block";
import { Button } from "#/components/ui/button";
import { Input } from "#/components/ui/input";
import {
	confirmModal,
	Modal,
	ModalBackdrop,
	ModalBody,
	ModalFooter,
	ModalPopup,
	ModalPortal,
	ModalRoot,
	ModalTitle,
	type ModalWidth,
} from "#/components/ui/modal";
import {
	Table,
	TableBody,
	TableHead,
	TableHeader,
	TableRow,
} from "#/components/ui/table";
import { Tag } from "#/components/ui/tag";
import { Control, Controls } from "../../kit/controls";
import { OverlayRow } from "../../kit/overlay-row";
import { DocPage } from "../../kit/page";
import { Segmented } from "../../kit/segmented";
import { Example, ExampleGrid, Stage } from "../../kit/stage";
import { useMotionCommands } from "../../motion";
import { useTokenNumber } from "../../state";

type Footer = "default" | "none";

const FOOTERS: { label: string; value: Footer }[] = [
	{ label: "取消 / 确定", value: "default" },
	{ label: "不要", value: "none" },
];
/** 面板宽照 lobe-ui 的 `width`，缺省 520。 */
type Width = "default" | "420" | "480" | "640";

const WIDTHS: { label: string; value: Width }[] = [
	{ label: "520", value: "default" },
	{ label: "420", value: "420" },
	{ label: "480", value: "480" },
	{ label: "640", value: "640" },
];

const EXPORT_NOTE =
	"导出的名单包含当前搜索条件下的全部候选人，每位一行，附上命中的证据。";

const EXPORT_COLUMNS = Array.from({ length: 24 }, (_, i) => `导出列 ${i + 1}`);

/** 试用：外壳工具条的打开、关闭、重播作用在这里的对话框上。 */
function Playground() {
	const read = useTokenNumber();
	const [open, setOpen] = useState(false);
	const afterClose = useMotionCommands(open, setOpen);
	const duration = (phase: "enter" | "exit") =>
		read(`--duration-modal-${phase}`);
	const [title, setTitle] = useState("导出名单");
	const [footer, setFooter] = useState<Footer>("default");
	const [width, setWidth] = useState<Width>("default");
	const close = () => setOpen(false);
	return (
		<div className="flex flex-col gap-4">
			<Controls>
				<Control className="grow" htmlFor="playground-modal-title" label="标题">
					<Input
						id="playground-modal-title"
						onChange={(event) => setTitle(event.target.value)}
						value={title}
					/>
				</Control>
				<Control label="表脚">
					<Segmented<Footer>
						onChange={setFooter}
						options={FOOTERS}
						value={footer}
					/>
				</Control>
				<Control label="宽度">
					<Segmented<Width>
						onChange={setWidth}
						options={WIDTHS}
						value={width}
					/>
				</Control>
			</Controls>
			<Stage
				footer={
					<>
						<span>进场 {duration("enter")} ms</span>
						<span>退场 {duration("exit")} ms</span>
					</>
				}
			>
				<Button onClick={() => setOpen(true)} type="primary">
					打开对话框
				</Button>
				<Modal
					afterClose={afterClose}
					onCancel={close}
					open={open}
					title={title}
					width={
						width === "default" ? undefined : (Number(width) as ModalWidth)
					}
				>
					<ModalBody>
						<p className="text-fg-secondary text-sm leading-6">{EXPORT_NOTE}</p>
					</ModalBody>
					{footer === "default" && (
						<ModalFooter>
							<Button onClick={close}>取消</Button>
							<Button onClick={close} type="primary">
								导出
							</Button>
						</ModalFooter>
					)}
				</Modal>
			</Stage>
		</div>
	);
}

function States() {
	return (
		<Block className="overflow-hidden" variant="outlined">
			<Table>
				<TableHeader>
					<TableRow>
						<TableHead>写法</TableHead>
						<TableHead>形态</TableHead>
						<TableHead>示例</TableHead>
					</TableRow>
				</TableHeader>
				<TableBody>
					<OverlayRow
						code="ModalBody · ModalFooter"
						label="长内容在正文滚动，操作栏固定"
						render={(open, close) => (
							<Modal onCancel={close} open={open} title="检查导出列">
								<ModalBody>
									<ul className="flex flex-col gap-3 text-sm">
										{EXPORT_COLUMNS.map((column) => (
											<li key={column}>{column}</li>
										))}
									</ul>
								</ModalBody>
								<ModalFooter bordered>
									<Button onClick={close}>取消</Button>
									<Button icon={DownloadIcon} onClick={close} type="primary">
										下载
									</Button>
								</ModalFooter>
							</Modal>
						)}
					/>
					<OverlayRow
						code="ModalBody"
						label="只提供正文"
						render={(open, close) => (
							<Modal onCancel={close} open={open} title="搜索条件">
								<ModalBody>
									<p className="text-fg-secondary text-sm leading-6">
										做过搜索推荐相关的后端开发，累计 3 年以上，本科及以上。
									</p>
								</ModalBody>
							</Modal>
						)}
					/>
					<OverlayRow
						code="ModalRoot …"
						label="原子件拼：标题只给读屏，正文不带内边距"
						render={(open, close) => (
							<ModalRoot
								onOpenChange={(next) => {
									if (!next) close();
								}}
								open={open}
							>
								<ModalPortal>
									<ModalBackdrop />
									<ModalPopup width={640}>
										<ModalTitle className="sr-only">候选人详情</ModalTitle>
										<ModalBody padded={false}>
											<div className="flex flex-col gap-2 p-6 text-sm">
												<span className="font-medium text-base">候选人 A</span>
												<span className="text-fg-secondary">
													后端开发 · 2022-03 至今
												</span>
											</div>
										</ModalBody>
									</ModalPopup>
								</ModalPortal>
							</ModalRoot>
						)}
					/>
				</TableBody>
			</Table>
		</Block>
	);
}

function ExportList() {
	const [open, setOpen] = useState(false);
	const [done, setDone] = useState(false);
	return (
		<>
			<Button onClick={() => setOpen(true)}>导出 24 人</Button>
			{done && <span className="text-fg-tertiary text-xs">已下载</span>}
			<Modal
				onCancel={() => setOpen(false)}
				open={open}
				title="导出这 24 人"
				width={420}
			>
				<ModalBody className="flex flex-col gap-4">
					<p className="text-fg-secondary">
						一份 Excel 表格，保留完整工号和匹配证据。
					</p>
					<div className="flex flex-wrap gap-1.5">
						{["当前岗位", "部门", "职级档", "学历"].map((col) => (
							<Tag key={col} variant="outlined">
								{col}
							</Tag>
						))}
					</div>
				</ModalBody>
				<ModalFooter>
					<Button onClick={() => setOpen(false)}>取消</Button>
					<Button
						icon={DownloadIcon}
						onClick={() => {
							setDone(true);
							setOpen(false);
						}}
						type="primary"
					>
						下载
					</Button>
				</ModalFooter>
			</Modal>
		</>
	);
}

function DeleteRecord() {
	const [deleted, setDeleted] = useState(false);
	return (
		<>
			<Button
				danger
				disabled={deleted}
				icon={TrashIcon}
				onClick={() =>
					confirmModal({
						content:
							"「做过推荐系统的后端」这次搜索的全部记录都会删除，删除后无法恢复。",
						okText: "删除",
						onOk: () =>
							new Promise<void>((resolve) =>
								window.setTimeout(() => {
									setDeleted(true);
									resolve();
								}, 1000),
							),
						title: "删除搜索记录",
					})
				}
			>
				删除
			</Button>
			{deleted && (
				<Button onClick={() => setDeleted(false)} size="small" type="text">
					还原示例
				</Button>
			)}
		</>
	);
}

function Usage() {
	return (
		<ExampleGrid>
			<Example
				description="删除这类收不回的动作先问一句：confirmModal 在事件里直接调，正文说清删的是哪一条、能不能恢复，确定钮是危险色。"
				title="删除前确认"
			>
				<DeleteRecord />
			</Example>
			<Example
				description="导出前说清表里有什么；确定钮的文字写动作。"
				title="导出名单"
			>
				<ExportList />
			</Example>
		</ExampleGrid>
	);
}

export function ModalPage() {
	return (
		<DocPage
			facts={[`${FOOTERS.length} 种表脚`, "可用原子件拼", "命令式确认框"]}
			rules={{
				notes: [
					"对话框挂在打开它的组件里，用受控的 open；关掉走 onCancel，确定后由调用处关。",
					"只用来打断需要确认或补一项输入的动作；一次阅读用 Drawer。",
					"操作按钮写清动作，放在 ModalFooter 中。",
					"面板宽照 lobe-ui 的 width 给，缺省 520；照 lobehub 的用法只用三档：一两句话加几个选项的 420（和 confirmModal 同宽），表单 480，要并排看内容的 640。调用处不写 max-w-*。",
					"删除这类收不回的动作用 confirmModal({ title, content, okText, onOk }) 问一句：onOk 返回 Promise 时确定钮转圈，兑现后关上；<ModalHost /> 在应用根上挂一次。",
					"ModalBody 负责正文滚动，ModalFooter 是它的同级节点。需要表单时，用 Form 包住两者，提交按钮仍属于同一个表单。提交时以 closable={false} 锁定背板、Esc 与关闭按钮。",
				],
				usage: `<Modal onCancel={close} open={open} title="导出名单">
  <ModalBody>名单包含当前条件下的候选人。</ModalBody>
  <ModalFooter>
    <Button onClick={close}>取消</Button>
    <Button onClick={exportList} type="primary">导出</Button>
  </ModalFooter>
</Modal>`,
			}}
			sections={[
				{ children: <Playground />, id: "playground", title: "试用对话框" },
				{ children: <States />, id: "appearance", title: "外观与状态" },
				{ children: <Usage />, id: "usage", title: "使用场景" },
			]}
		/>
	);
}
