import type { ReactNode } from "react";
import { NavHeader, NavHeaderTitle } from "#/components/ui/app-layout";
import { Block } from "#/components/ui/block";
import { Breadcrumb } from "#/components/ui/breadcrumb";
import { Tag } from "#/components/ui/tag";
import { DocPage } from "../../kit/page";
import { Stage } from "../../kit/stage";
import { stay } from "../../kit/stay";

/** 交给 `render` 的上级链接：类名和名字由 Breadcrumb 填进来，点下去留在这一页。 */
function ListsLink({
	className,
	children,
}: {
	className?: string;
	children?: ReactNode;
}) {
	return (
		<a className={className} href="/lists" onClick={stay}>
			{children}
		</a>
	);
}

function Playground() {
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
					items={[
						{ key: "lists", label: "寻访清单", render: <ListsLink /> },
						{ key: "current", label: "平台技术负责人" },
					]}
				/>
				<Breadcrumb
					items={[
						{ key: "lists", label: "寻访清单", render: <ListsLink /> },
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

/** 上一行是一级页的标题，下一行是下一级的面包屑：两行的字左缘对齐。 */
function InHeader() {
	return (
		<Block className="w-full max-w-xl overflow-hidden" variant="outlined">
			<NavHeader left={<NavHeaderTitle>寻访清单</NavHeaderTitle>} />
			<NavHeader
				left={
					<Breadcrumb
						items={[
							{ key: "lists", label: "寻访清单", render: <ListsLink /> },
							{ key: "current", label: "大模型与推荐算法 Tech Lead" },
						]}
					/>
				}
			/>
		</Block>
	);
}

export function BreadcrumbPage() {
	return (
		<DocPage
			facts={["14px，项与分隔隔 8px", "上级可点返回", "末级 500 字重、截断"]}
			rules={{
				notes: [
					"二级详情页与子工作区的页头用 Breadcrumb 交代当前所在层级，不单放一个返回钮。",
					"上级使用次级字色，悬停切正文色；末级使用 500 字重正文色并自动省略截断。",
					"两边留的 8px 和 NavHeaderTitle 一样，放进页头不用再补边距。",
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
				{ children: <InHeader />, id: "in-header", title: "放进页头" },
			]}
		/>
	);
}
