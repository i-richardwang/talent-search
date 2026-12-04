/** 剥离 HTML 标签与属性，仅保留文本节点（不计算 CSS，不识别 display:none）。 */
export function visibleText(html: string): string {
	return html
		.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/g, " ")
		.replace(/<[^>]*>/g, " ")
		.replace(/&nbsp;/g, " ")
		.replace(/&lt;/g, "<")
		.replace(/&gt;/g, ">")
		.replace(/&quot;/g, '"')
		.replace(/&#x27;|&#39;/g, "'")
		.replace(/&amp;/g, "&")
		.replace(/\s+/g, " ")
		.trim();
}

export function classLists(html: string): string[][] {
	return [...html.matchAll(/<[a-z][^>]*?\bclass="([^"]*)"/g)].map((m) =>
		(m[1] ?? "").split(/\s+/).filter(Boolean),
	);
}

export function classesWith(html: string, name: string) {
	return classLists(html).find((list) => list.includes(name));
}
