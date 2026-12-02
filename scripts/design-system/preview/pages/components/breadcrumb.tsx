import { useState } from "react";
import { Breadcrumb } from "#/components/ui/breadcrumb";
import { Tag } from "#/components/ui/tag";
import { DocPage } from "../../kit/page";
import { Stage } from "../../kit/stage";

function Playground() {
	const [depth, setDepth] = useState<"detail" | "list">("detail");
	return (
		<Stage
			footer={
				<>
					<span>上级可点返回，末级显示当前对象名</span>
					<span>仅异常或非默认态（如已归档）附带轻量标签</span>
				</>
			}
		>
			<div className="flex flex-col gap-3">
				<Breadcrumb
					items={
						depth === "detail"
							? [
									{
										key: "lists",
										label: "寻访清单",
										onClick: () => setDepth("list"),
									},
									{ key: "current", label: "平台技术负责人" },
								]
							: [
									{
										key: "lists",
										label: "寻访清单",
										onClick: () => setDepth("detail"),
									},
								]
					}
				/>
				<Breadcrumb
					items={[
						{ key: "lists", label: "寻访清单", onClick: () => {} },
						{
							key: "archived",
							label: (
								<span className="inline-flex items-center gap-2">
									<span>历史招聘专项</span>
									<Tag size="small">已归档</Tag>
								</span>
							),
						},
					]}
				/>
			</div>
		</Stage>
	);
}

export function BreadcrumbPage() {
	return (
		<DocPage
			facts={["二级顶栏路径", "上级可点返回", "末级加粗截断"]}
			rules={{
				notes: [
					"二级详情页与子工作区顶栏统一用 Breadcrumb 替代孤立返回按钮，清晰交代当前所在层级。",
					"上级使用次级字色，悬停切正文色；末级使用 500 字重正文色并自动省略截断。",
				],
				usage: `<Breadcrumb
  items={[
    { key: "lists", label: "寻访清单", render: <Link to="/lists" /> },
    { key: "current", label: list.name },
  ]}
/>`,
			}}
			sections={[
				{ children: <Playground />, id: "playground", title: "常见用法" },
			]}
		/>
	);
}
