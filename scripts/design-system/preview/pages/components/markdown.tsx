import { Markdown } from "#/components/ui/markdown";
import { DocPage } from "../../kit/page";

const example = `### 推荐算法岗位

找到 **3 位**有相关经验的人。

- 优先了解推荐系统经验
  - 关注召回和排序
- 确认是否带过团队

| 方向 | 人数 |
| --- | --- |
| 推荐系统 | 2 |
| 搜索排序 | 1 |

> 工作地点有待确认。`;

export function MarkdownPage() {
	return (
		<DocPage
			facts={["支持流式回复", "纯文本输入"]}
			rules={{
				notes: ["用于展示 AI 助手回复。原始 HTML 按文本显示。"],
				usage: "<Markdown>{reply}</Markdown>",
			}}
			sections={[
				{
					id: "reply",
					title: "助手回复",
					children: <Markdown>{example}</Markdown>,
				},
			]}
		/>
	);
}
