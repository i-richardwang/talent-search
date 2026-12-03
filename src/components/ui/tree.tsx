"use client";

import { Collapsible } from "@base-ui/react/collapsible";
import { ChevronRightIcon } from "lucide-react";
import {
	type KeyboardEvent,
	type ReactNode,
	useMemo,
	useRef,
	useState,
} from "react";
import { cn } from "#/lib/utils";
import { Checkbox } from "./checkbox";
import { Icon } from "./icon";

/*
 * 树，照 lobe-ui 的 base-ui Tree：一行 32 高，每级缩进 20，标题 14px、和行内图标隔 6px。
 * 整行响应悬停和点击。展开可以交给调用处（`expandedKeys`），也可以只给初值（`defaultExpandedKeys`）。
 * `checkable` 时每行一个复选框，点这一行就是勾选；勾一个不牵连上下级，上下级怎么联动由调用处定。
 * 键盘：上下键、Home、End 走行，右键展开或进到第一个下级，左键收起或回到上级，
 * Enter 和空格同点这一行（能勾时勾选，否则选中），`*` 展开同级的全部。
 */

export type TreeDataNode = {
	key: string;
	title: ReactNode;
	children?: readonly TreeDataNode[];
	disabled?: boolean;
};

type FlatRow = {
	node: TreeDataNode;
	parentKey: string | null;
	hasChildren: boolean;
};

const ARC = 6;
const SWITCHER_CENTER = 11.5;
const INDENT = 20;
const ROW_HEIGHT = 32;

function guidePath(depth: number, isLast: boolean, trail: readonly boolean[]) {
	const cx = (i: number) => i * INDENT + SWITCHER_CENTER;
	let d = "";
	trail.forEach((more, i) => {
		if (more && i > 0) d += `M${cx(i)} 0V${ROW_HEIGHT}`;
	});
	const x = cx(depth - 1);
	const y = ROW_HEIGHT / 2;
	const elbow = `M${x} ${y - ARC}A${ARC} ${ARC} 0 0 0 ${x + ARC} ${y}H${x + INDENT - 2}`;
	d += isLast
		? `M${x} 0V${y - ARC}${elbow.slice(elbow.indexOf("A"))}`
		: `M${x} 0V${ROW_HEIGHT}${elbow}`;
	return d;
}

const hasChildren = (node: TreeDataNode) => Boolean(node.children?.length);

function flattenVisible(
	nodes: readonly TreeDataNode[],
	expanded: ReadonlySet<string>,
	parentKey: string | null = null,
	out: FlatRow[] = [],
): FlatRow[] {
	for (const node of nodes) {
		out.push({ node, parentKey, hasChildren: hasChildren(node) });
		if (node.children && hasChildren(node) && expanded.has(node.key)) {
			flattenVisible(node.children, expanded, node.key, out);
		}
	}
	return out;
}

const NONE: readonly string[] = [];

type Context = {
	activeKey: string | null;
	checkable: boolean;
	checked: ReadonlySet<string>;
	disabled: boolean;
	expanded: ReadonlySet<string>;
	selected: ReadonlySet<string>;
	showLine: boolean;
	activate: (node: TreeDataNode) => void;
	onKeyDown: (key: string, event: KeyboardEvent) => void;
	registerRow: (key: string, el: HTMLDivElement | null) => void;
	setActiveKey: (key: string) => void;
	toggleCheck: (node: TreeDataNode) => void;
	toggleExpand: (node: TreeDataNode) => void;
};

export function Tree({
	"aria-label": ariaLabel,
	checkable = false,
	checkedKeys = NONE,
	defaultExpandedKeys = NONE,
	disabled = false,
	expandedKeys: expandedKeysProp,
	onCheck,
	onExpand,
	onSelect,
	selectedKeys = NONE,
	showLine = false,
	treeData,
}: {
	"aria-label"?: string;
	checkable?: boolean;
	checkedKeys?: readonly string[];
	defaultExpandedKeys?: readonly string[];
	disabled?: boolean;
	expandedKeys?: readonly string[];
	onCheck?: (
		keys: string[],
		info: { checked: boolean; node: TreeDataNode },
	) => void;
	onExpand?: (
		keys: string[],
		info: { expanded: boolean; node: TreeDataNode },
	) => void;
	onSelect?: (
		keys: string[],
		info: { node: TreeDataNode; selected: boolean },
	) => void;
	selectedKeys?: readonly string[];
	showLine?: boolean;
	treeData: readonly TreeDataNode[];
}) {
	const [expandedState, setExpandedState] =
		useState<readonly string[]>(defaultExpandedKeys);
	const expandedKeys = expandedKeysProp ?? expandedState;
	const expanded = useMemo(() => new Set(expandedKeys), [expandedKeys]);
	const selected = useMemo(() => new Set(selectedKeys), [selectedKeys]);
	const checked = useMemo(() => new Set(checkedKeys), [checkedKeys]);
	const flat = useMemo(
		() => flattenVisible(treeData, expanded),
		[treeData, expanded],
	);
	const rowRefs = useRef(new Map<string, HTMLDivElement>());
	const [activeKeyState, setActiveKey] = useState<string | null>(null);
	const shown = (key: string | null | undefined) =>
		key != null && flat.some((row) => row.node.key === key);
	const activeKey = shown(activeKeyState)
		? activeKeyState
		: (selectedKeys.find(shown) ?? flat[0]?.node.key ?? null);

	const isDisabled = (node: TreeDataNode) => disabled || Boolean(node.disabled);

	function focusRow(key: string) {
		setActiveKey(key);
		rowRefs.current.get(key)?.focus();
	}

	function setExpanded(next: string[], node: TreeDataNode, open: boolean) {
		if (!expandedKeysProp) setExpandedState(next);
		onExpand?.(next, { expanded: open, node });
	}

	function toggleExpand(node: TreeDataNode) {
		const open = !expanded.has(node.key);
		setExpanded(
			open
				? [...expandedKeys, node.key]
				: expandedKeys.filter((key) => key !== node.key),
			node,
			open,
		);
	}

	function select(node: TreeDataNode) {
		if (isDisabled(node)) return;
		setActiveKey(node.key);
		onSelect?.([node.key], { node, selected: true });
	}

	function toggleCheck(node: TreeDataNode) {
		if (isDisabled(node)) return;
		const on = !checked.has(node.key);
		setActiveKey(node.key);
		onCheck?.(
			on
				? [...checkedKeys, node.key]
				: checkedKeys.filter((key) => key !== node.key),
			{ checked: on, node },
		);
	}

	const activate = (node: TreeDataNode) =>
		checkable ? toggleCheck(node) : select(node);

	function onKeyDown(key: string, event: KeyboardEvent) {
		const index = flat.findIndex((row) => row.node.key === key);
		const row = flat[index];
		if (!row) return;
		const go = (target: FlatRow | undefined) => {
			event.preventDefault();
			if (target) focusRow(target.node.key);
		};
		switch (event.key) {
			case "ArrowDown":
				return go(flat[index + 1]);
			case "ArrowUp":
				return go(flat[index - 1]);
			case "Home":
				return go(flat[0]);
			case "End":
				return go(flat[flat.length - 1]);
			case "ArrowRight":
				event.preventDefault();
				if (!row.hasChildren) return;
				if (expanded.has(key)) go(flat[index + 1]);
				else toggleExpand(row.node);
				return;
			case "ArrowLeft":
				event.preventDefault();
				if (row.hasChildren && expanded.has(key)) toggleExpand(row.node);
				else if (row.parentKey) focusRow(row.parentKey);
				return;
			case "Enter":
			case " ":
				event.preventDefault();
				return activate(row.node);
			case "*": {
				event.preventDefault();
				const closed = flat
					.filter(
						(r) =>
							r.parentKey === row.parentKey &&
							r.hasChildren &&
							!expanded.has(r.node.key),
					)
					.map((r) => r.node.key);
				if (closed.length > 0)
					setExpanded([...expandedKeys, ...closed], row.node, true);
				return;
			}
		}
	}

	const ctx: Context = {
		activeKey,
		activate,
		checkable,
		checked,
		disabled,
		expanded,
		onKeyDown,
		registerRow: (key, el) => {
			if (el) rowRefs.current.set(key, el);
			else rowRefs.current.delete(key);
		},
		selected,
		setActiveKey,
		showLine,
		toggleCheck,
		toggleExpand,
	};

	return (
		<div aria-label={ariaLabel} className="ui-tree" role="tree">
			{treeData.map((node, index) => (
				<TreeNode
					ctx={ctx}
					depth={0}
					isLast={index === treeData.length - 1}
					key={node.key}
					node={node}
					trail={[]}
				/>
			))}
		</div>
	);
}

function TreeNode({
	ctx,
	node,
	depth,
	isLast,
	trail,
}: {
	ctx: Context;
	node: TreeDataNode;
	depth: number;
	isLast: boolean;
	trail: readonly boolean[];
}) {
	const expandable = hasChildren(node);
	const expanded = expandable && ctx.expanded.has(node.key);
	const disabled = ctx.disabled || Boolean(node.disabled);
	const children = node.children ?? [];

	return (
		<>
			<div
				aria-checked={ctx.checkable ? ctx.checked.has(node.key) : undefined}
				aria-disabled={disabled || undefined}
				aria-expanded={expandable ? expanded : undefined}
				aria-level={depth + 1}
				aria-selected={ctx.selected.has(node.key)}
				className={cn("ui-tree-node", disabled && "ui-tree-node-disabled")}
				onClick={() => ctx.activate(node)}
				onFocus={() => ctx.setActiveKey(node.key)}
				onKeyDown={(event) => ctx.onKeyDown(node.key, event)}
				ref={(el) => ctx.registerRow(node.key, el)}
				role="treeitem"
				style={{ height: ROW_HEIGHT, paddingInlineStart: depth * INDENT }}
				tabIndex={ctx.activeKey === node.key ? 0 : -1}
			>
				{ctx.showLine && depth > 0 && (
					<svg
						aria-hidden="true"
						className="ui-tree-guide"
						height={ROW_HEIGHT}
						width={depth * INDENT}
					>
						<path d={guidePath(depth, isLast, trail)} />
					</svg>
				)}
				<button
					aria-hidden="true"
					className={cn(
						"ui-tree-switcher",
						!expandable && "ui-tree-switcher-leaf",
					)}
					onClick={(event) => {
						event.stopPropagation();
						if (expandable) ctx.toggleExpand(node);
					}}
					tabIndex={-1}
					type="button"
				>
					<Icon icon={ChevronRightIcon} size="small" />
				</button>
				{ctx.checkable && (
					<Checkbox
						checked={ctx.checked.has(node.key)}
						className="ui-tree-checkbox"
						disabled={disabled}
						onChange={() => ctx.toggleCheck(node)}
						onClick={(event) => event.stopPropagation()}
						tabIndex={-1}
					/>
				)}
				<span className="ui-tree-title">{node.title}</span>
			</div>
			{expandable && (
				<Collapsible.Root open={expanded}>
					<Collapsible.Panel className="ui-collapsible-panel">
						{children.map((child, index) => (
							<TreeNode
								ctx={ctx}
								depth={depth + 1}
								isLast={index === children.length - 1}
								key={child.key}
								node={child}
								trail={[...trail, !isLast]}
							/>
						))}
					</Collapsible.Panel>
				</Collapsible.Root>
			)}
		</>
	);
}
