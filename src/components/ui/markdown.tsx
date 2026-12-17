import type { ReactNode } from "react";
import { cn } from "#/kernel/utils";

function safeLink(url: string) {
	return !/[\s\\]/.test(url) && /^(?:https?:\/\/[^/]|\/(?!\/))/i.test(url);
}

function inline(text: string, depth = 0): ReactNode {
	if (depth >= 8) return text;
	const tokens =
		/`([^`\n]+)`|\*\*([^*\n]+)\*\*|(?<!\*)\*([^*\n]+)\*(?!\*)|~~([^~\n]+)~~|\[([^[\]\n]+)\]\(([^()\n]+)\)/g;
	const nodes: ReactNode[] = [];
	let last = 0;
	for (const match of text.matchAll(tokens)) {
		const [raw, code, strong, em, del, label, url] = match;
		const key = match.index;
		nodes.push(text.slice(last, key));
		if (code) nodes.push(<code key={key}>{code}</code>);
		else if (strong)
			nodes.push(<strong key={key}>{inline(strong, depth + 1)}</strong>);
		else if (em) nodes.push(<em key={key}>{inline(em, depth + 1)}</em>);
		else if (del) nodes.push(<del key={key}>{inline(del, depth + 1)}</del>);
		else if (url && safeLink(url))
			nodes.push(
				<a
					key={key}
					href={url}
					rel={url.startsWith("/") ? undefined : "noopener noreferrer"}
					target={url.startsWith("/") ? undefined : "_blank"}
				>
					{label}
				</a>,
			);
		else nodes.push(raw);
		last = key + raw.length;
	}
	nodes.push(text.slice(last));
	return nodes;
}

const bullet = /^(\s*)([-+*]|\d+\.)\s+(.+)$/;
const heading = /^\s*(#{1,4})\s+(.+)$/;
const fence = /^\s*```/;
const quote = /^\s*>\s?/;
const rule = /^\s*-{3,}\s*$/;
const cells = (line: string) =>
	line
		.trim()
		.replace(/^\||\|$/g, "")
		.split("|")
		.map((cell, column) => ({ value: cell.trim(), column }));
function tableAt(lines: string[], i: number) {
	const head = lines[i],
		bar = lines[i + 1];
	if (!head?.includes("|") || !bar?.includes("|")) return false;
	const columns = cells(bar);
	return (
		columns.length === cells(head).length &&
		columns.every(({ value: s }) => /^:?-{3,}:?$/.test(s))
	);
}

function blocks(lines: string[], depth = 0): ReactNode {
	if (depth >= 16) return lines.join("\n");
	const nodes: ReactNode[] = [];
	let i = 0;
	while (i < lines.length) {
		const key = i;
		const line = lines[i++] ?? "";
		if (!line.trim()) continue;
		const title = line.match(heading);
		const item = line.match(bullet);
		if (fence.test(line)) {
			const start = i;
			while (i < lines.length && !/^\s*```\s*$/.test(lines[i] ?? "")) i++;
			const body = lines.slice(start, i).join("\n");
			nodes.push(
				<pre key={key}>
					<code>{body}</code>
				</pre>,
			);
			i++;
		} else if (title) {
			const Tag =
				(["h1", "h2", "h3", "h4"] as const)[(title[1]?.length ?? 1) - 1] ??
				"h4";
			nodes.push(<Tag key={key}>{inline(title[2] ?? "")}</Tag>);
		} else if (rule.test(line)) {
			nodes.push(<hr key={key} />);
		} else if (quote.test(line)) {
			const quoted = [line.replace(quote, "")];
			while (i < lines.length && quote.test(lines[i] ?? ""))
				quoted.push((lines[i++] ?? "").replace(quote, ""));
			nodes.push(
				<blockquote key={key}>{blocks(quoted, depth + 1)}</blockquote>,
			);
		} else if (item) {
			const indent = item[1]?.length ?? 0;
			const ordered = item[2]?.endsWith(".");
			const List = ordered ? "ol" : "ul";
			const items: ReactNode[] = [];
			i = key;
			while (i < lines.length) {
				const row = lines[i]?.match(bullet);
				if (
					!row ||
					row[1]?.length !== indent ||
					row[2]?.endsWith(".") !== ordered
				)
					break;
				const start = i++;
				const body = [row[3] ?? ""];
				while (i < lines.length) {
					const next = lines[i] ?? "";
					if (next.search(/\S/) <= indent) break;
					body.push(next.slice(indent + 1));
					i++;
				}
				items.push(
					<li key={start}>
						{body.length === 1
							? inline(body[0] ?? "")
							: blocks(body, depth + 1)}
					</li>,
				);
			}
			nodes.push(<List key={key}>{items}</List>);
		} else if (tableAt(lines, key)) {
			const columns = cells(line);
			i++;
			const rows: ReactNode[] = [];
			while (i < lines.length && lines[i]?.includes("|")) {
				const row = cells(lines[i] ?? "");
				rows.push(
					<tr key={i++}>
						{row.map(({ value: cell, column }) => (
							<td key={column}>{inline(cell)}</td>
						))}
					</tr>,
				);
			}
			nodes.push(
				<div key={key} className="ui-markdown-table">
					<table>
						<thead>
							<tr>
								{columns.map(({ value: cell, column }) => (
									<th key={column}>{inline(cell)}</th>
								))}
							</tr>
						</thead>
						<tbody>{rows}</tbody>
					</table>
				</div>,
			);
		} else {
			while (i < lines.length) {
				const next = lines[i] ?? "";
				if (
					!next.trim() ||
					[quote, fence, heading, rule, bullet].some((pattern) =>
						pattern.test(next),
					) ||
					tableAt(lines, i)
				)
					break;
				i++;
			}
			nodes.push(<p key={key}>{inline(lines.slice(key, i).join("\n"))}</p>);
		}
	}
	return nodes;
}

export function Markdown({
	children,
	compact = false,
}: {
	children: string;
	compact?: boolean;
}) {
	return (
		<div className={cn("ui-markdown", compact && "ui-markdown-compact")}>
			{blocks(children.split(/\r?\n/))}
		</div>
	);
}
