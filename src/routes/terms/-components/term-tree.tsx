import { useNavigate } from "@tanstack/react-router";
import {
	ChevronsDownUpIcon,
	ChevronsUpDownIcon,
	SearchXIcon,
	TagsIcon,
} from "lucide-react";
import { useMemo, useState } from "react";
import { StatusBadge } from "#/components/status-badge";
import { Button } from "#/components/ui/button";
import { Empty } from "#/components/ui/empty";
import { SearchBar } from "#/components/ui/search-bar";
import { Tag } from "#/components/ui/tag";
import { Text } from "#/components/ui/text";
import { Tree, type TreeNodeData } from "#/components/ui/tree";
import { integer } from "#/lib/format";
import { ListSurface } from "#/routes/-components/admin-page";
import type { TermTreeItem } from "#/server/terms";

type BuiltNode = TermTreeItem & {
	children: BuiltNode[];
};

function buildForest(items: readonly TermTreeItem[]): BuiltNode[] {
	const byWord = new Map<string, BuiltNode>();
	for (const item of items) {
		byWord.set(item.canonical, { ...item, children: [] });
	}
	const roots: BuiltNode[] = [];
	for (const node of byWord.values()) {
		const parent = node.parent ? byWord.get(node.parent) : undefined;
		if (parent && parent !== node) parent.children.push(node);
		else roots.push(node);
	}
	const sortNodes = (list: BuiltNode[]) => {
		list.sort(
			(a, b) => b.people - a.people || a.canonical.localeCompare(b.canonical),
		);
		for (const item of list) sortNodes(item.children);
	};
	sortNodes(roots);
	return roots;
}

function filterForest(
	nodes: readonly BuiltNode[],
	needle: string,
	autoExpand: Set<string>,
): BuiltNode[] {
	const q = needle.trim().toLowerCase();
	if (!q) return [...nodes];
	const kept: BuiltNode[] = [];
	for (const node of nodes) {
		const selfMatch =
			node.canonical.toLowerCase().includes(q) ||
			node.aliases.some((alias) => alias.toLowerCase().includes(q));
		const matchedChildren = filterForest(node.children, q, autoExpand);
		if (selfMatch || matchedChildren.length > 0) {
			if (matchedChildren.length > 0) autoExpand.add(node.canonical);
			kept.push({
				...node,
				children: selfMatch ? node.children : matchedChildren,
			});
		}
	}
	return kept;
}

function collectBranchKeys(nodes: readonly BuiltNode[], out: Set<string>) {
	for (const node of nodes) {
		if (node.children.length > 0) {
			out.add(node.canonical);
			collectBranchKeys(node.children, out);
		}
	}
}

/** 技能词典层级树视图：按宽词 → 细词归属呈现，支持实时搜索展开与一键跳转词条详情。 */
export function TermTreeView({
	items,
	selected,
	showPending = false,
}: {
	items: readonly TermTreeItem[];
	selected?: string;
	showPending?: boolean;
}) {
	const navigate = useNavigate({ from: "/terms" });
	const [query, setQuery] = useState("");
	const forest = useMemo(() => buildForest(items), [items]);
	const [expanded, setExpanded] = useState<Set<string>>(() => {
		// 默认展开人数最多的前 6 个带细分的宽词分支，首屏即能直观感知层级结构
		const initial = new Set<string>();
		let count = 0;
		for (const root of forest) {
			if (root.children.length > 0 && count < 6) {
				initial.add(root.canonical);
				count++;
			}
		}
		return initial;
	});

	const [searchToggled, setSearchToggled] = useState<Set<string>>(
		() => new Set(),
	);

	function updateQuery(next: string) {
		setQuery(next);
		setSearchToggled(new Set());
	}

	const { visible, effectiveExpanded } = useMemo(() => {
		const auto = new Set<string>();
		const filtered = filterForest(forest, query, auto);
		if (!query.trim()) {
			return { visible: filtered, effectiveExpanded: expanded };
		}
		const merged = new Set(auto);
		for (const key of searchToggled) {
			if (merged.has(key)) merged.delete(key);
			else merged.add(key);
		}
		return { visible: filtered, effectiveExpanded: merged };
	}, [forest, query, expanded, searchToggled]);

	const allBranchKeys = useMemo(() => {
		const keys = new Set<string>();
		collectBranchKeys(forest, keys);
		return keys;
	}, [forest]);

	const treeNodes = useMemo(() => {
		const mapNodes = (nodes: readonly BuiltNode[]): TreeNodeData[] =>
			nodes.map((node) => ({
				key: node.canonical,
				label: (
					<span className="flex min-w-0 items-center gap-2">
						<span className="truncate">{node.canonical}</span>
						{node.aliases.length > 0 && (
							<Tag size="small">+{node.aliases.length} 写法</Tag>
						)}
						{showPending && node.pending && (
							<StatusBadge tone="pending">等待判定</StatusBadge>
						)}
					</span>
				),
				extra: <span className="tabular-nums">{integer(node.people)} 人</span>,
				children:
					node.children.length > 0 ? mapNodes(node.children) : undefined,
			}));
		return mapNodes(visible);
	}, [visible, showPending]);

	return (
		<div className="flex flex-col gap-3">
			<div className="flex flex-wrap items-center gap-2">
				<SearchBar
					aria-label="在技能层级树中过滤"
					className="w-72 max-w-full"
					onChange={updateQuery}
					onSearch={updateQuery}
					placeholder="过滤技能名或别名…"
					value={query}
				/>
				<Text className="text-fg-tertiary tabular-nums" size="xs">
					共 {integer(items.length)} 项技能，{integer(forest.length)} 个顶层分类
				</Text>
				{allBranchKeys.size > 0 && !query.trim() && (
					<div className="ms-auto flex items-center gap-1">
						<Button
							icon={ChevronsUpDownIcon}
							onClick={() => setExpanded(new Set(allBranchKeys))}
							size="small"
							type="text"
						>
							全部展开
						</Button>
						<Button
							icon={ChevronsDownUpIcon}
							onClick={() => setExpanded(new Set())}
							size="small"
							type="text"
						>
							全部收起
						</Button>
					</div>
				)}
			</div>

			<ListSurface>
				{treeNodes.length === 0 ? (
					<Empty
						action={
							query.trim() ? (
								<Button onClick={() => updateQuery("")}>清除过滤</Button>
							) : undefined
						}
						icon={query.trim() ? SearchXIcon : TagsIcon}
						size="large"
						title={query.trim() ? "没有匹配的技能分支" : "暂无技能词条"}
					/>
				) : (
					<div className="p-3">
						<Tree
							aria-label="技能层级树"
							expandedKeys={effectiveExpanded}
							nodes={treeNodes}
							onSelect={(word) =>
								void navigate({
									params: { word },
									resetScroll: false,
									search: (prev) => prev,
									to: "/terms/$word",
								})
							}
							onToggle={(key) => {
								const setTarget = query.trim() ? setSearchToggled : setExpanded;
								setTarget((prev) => {
									const next = new Set(prev);
									if (next.has(key)) next.delete(key);
									else next.add(key);
									return next;
								});
							}}
							selectedKey={selected}
						/>
					</div>
				)}
			</ListSurface>
		</div>
	);
}
