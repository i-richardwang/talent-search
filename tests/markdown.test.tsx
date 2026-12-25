import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { Markdown } from "#/components/ui/markdown";

const render = (text: string) =>
	renderToStaticMarkup(<Markdown>{text}</Markdown>);

test("回复支持标题、段落、引用、嵌套清单、表格和代码", () => {
	const html = render(
		"# 一\n## 二\n### 三\n#### 四\n\n**重点** *强调* ~~删除~~ `条件`\n\n1. 第一项\n   - 明细\n     - 补充\n2. 第二项\n\n> 提醒\n---\n| 方向 | 人数 |\n| --- | :---: |\n| 推荐 | 2 |\n\n```txt\n<span>\n```",
	);
	for (const tag of [
		"h1",
		"h2",
		"h3",
		"h4",
		"p",
		"strong",
		"em",
		"del",
		"code",
		"ol",
		"blockquote",
		"table",
		"thead",
		"tbody",
		"td",
		"th",
		"pre",
	])
		assert.ok(html.includes(`<${tag}>`), tag);
	assert.equal(html.match(/<ul>/g)?.length, 2);
	assert.match(html, /<hr/);
	assert.match(html, /&lt;span&gt;/);
});
test("只保留安全链接，原始标签始终作为文本", () => {
	const html = render(
		"[站内](/s/abc) [参考](https://example.org) [站点](http://example.org) [坏](javascript:alert(1)) [坏](JaVaScRiPt:test) [坏](data:text/html,hello) [坏](//example.org) [坏](/\\test) <img src=x onerror=alert(1)>",
	);
	assert.equal(html.match(/href=/g)?.length, 3);
	assert.match(html, /<a href="\/s\/abc">站内<\/a>/);
	assert.match(
		html,
		/<a href="https:\/\/example\.org" rel="noopener noreferrer" target="_blank">参考<\/a>/,
	);
	assert.doesNotMatch(html, /<img|href="(?:javascript|data|\/\/)/i);
});
test("生成中的标记和未闭合代码保留正文", () => {
	assert.match(render("正在 **补充"), /正在 \*\*补充/);
	assert.match(
		render("```ts\nconst value = 1"),
		/<code>const value = 1<\/code>/,
	);
	assert.match(render(`${"> ".repeat(1000)}末尾`), /末尾/);
});

test("同名的不同人员在表格和加粗中指向各自档案，正文不能伪造引用或把姓名装进外链", () => {
	const name = "合成|[甲](https://invalid.example)";
	const text = `\uFFFC0\uFFFC\n\n| **${name}** | 名单 |\n| --- | --- |\n| [${name}](https://invalid.example) | [链接](https://invalid.example/${name}) |`;
	const spans = [...text.matchAll(/合成\|/g)].map(({ index: start }, i) => ({
		start,
		end: start + name.length,
		node: (
			<a key={start} href={`/p/synth-${i}`}>
				{name}
			</a>
		),
	}));
	const html = renderToStaticMarkup(<Markdown spans={spans}>{text}</Markdown>);
	assert.match(html, /<th><strong><a href="\/p\/synth-0">/);
	assert.match(html, /<td><a href="\/p\/synth-1">/);
	assert.equal(html.match(/href=/g)?.length, 2);
	assert.doesNotMatch(html, /href="https:|\uFFFC/);
});

test("助手只允许本地生成的人员链接，正文里的网址、图片和伪造档案链接均不导航", () => {
	const text =
		"[合成甲](/p/wrong) [详情](https://invalid.example/合成甲) ![图](https://invalid.example) ![](https://invalid.example/other)";
	const html = renderToStaticMarkup(
		<Markdown
			links={false}
			spans={[
				{
					start: 1,
					end: 4,
					node: (
						<a key="p" href="/p/correct">
							合成甲
						</a>
					),
				},
			]}
		>
			{text}
		</Markdown>,
	);
	assert.equal(html.match(/href=/g)?.length, 1);
	assert.match(html, /href="\/p\/correct">合成甲<\/a> 详情 图/);
	assert.doesNotMatch(html, /wrong|invalid\.example|<img/);
});
