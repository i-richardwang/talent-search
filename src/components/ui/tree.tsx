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
import { Icon } from "./icon";

export type TreeNodeData = {
	key: string;
	label: ReactNode;
	extra?: ReactNode;
	children?: readonly TreeNodeData[];
};

type FlatRow = {
	key: string;
	parentKey: string | null;
	hasChildren: boolean;
};

const ARC = 6;
const SWITCHER_CENTER = 11.5;
const INDENT = 20;
const ROW_HEIGHT = 32;

function guidePath(
	depth: number,
	isLast: boolean,
	trail: readonly boolean[],
	indent: number,
	height: number,
) {
	const cx = (i: number) => i * indent + SWITCHER_CENTER;
	let d = "";
	trail.forEach((more, i) => {
		if (more && i > 0) d += `M${cx(i)} 0V${height}`;
	});
	const x = cx(depth - 1);
	const y = height / 2;
	const elbow = `M${x} ${y - ARC}A${ARC} ${ARC} 0 0 0 ${x + ARC} ${y}H${x + indent - 2}`;
	d += isLast
		? `M${x} 0V${y - ARC}${elbow.slice(elbow.indexOf("A"))}`
		: `M${x} 0V${height}${elbow}`;
	return d;
}

function flattenVisible(
	nodes: readonly TreeNodeData[],
	expandedKeys: ReadonlySet<string>,
	parentKey: string | null = null,
	out: FlatRow[] = [],
): FlatRow[] {
	for (const node of nodes) {
		const hasChildren = Boolean(node.children?.length);
		out.push({ key: node.key, parentKey, hasChildren });
		if (hasChildren && expandedKeys.has(node.key) && node.children) {
			flattenVisible(node.children, expandedKeys, node.key, out);
		}
	}
	return out;
}

export function Tree({
	"aria-label": ariaLabel,
	nodes,
	selectedKey,
	expandedKeys,
	showLine = true,
	onSelect,
	onToggle,
	className,
}: {
	"aria-label"?: string;
	nodes: readonly TreeNodeData[];
	selectedKey?: string;
	expandedKeys: ReadonlySet<string>;
	showLine?: boolean;
	onSelect: (key: string) => void;
	onToggle: (key: string) => void;
	className?: string;
}) {
	const rowRefs = useRef<Map<string, HTMLDivElement>>(new Map());
	const flat = useMemo(
		() => flattenVisible(nodes, expandedKeys),
		[nodes, expandedKeys],
	);
	const [activeKeyState, setActiveKeyState] = useState<string | null>(null);
	const activeKey =
		activeKeyState && flat.some((row) => row.key === activeKeyState)
			? activeKeyState
			: selectedKey && flat.some((row) => row.key === selectedKey)
				? selectedKey
				: (flat[0]?.key ?? null);

	function focusKey(key: string) {
		setActiveKeyState(key);
		rowRefs.current.get(key)?.focus();
	}

	function handleKeyDown(key: string, event: KeyboardEvent) {
		const index = flat.findIndex((row) => row.key === key);
		if (index < 0) return;
		const row = flat[index];
		if (!row) return;

		if (event.key === "ArrowDown") {
			event.preventDefault();
			const next = flat[index + 1];
			if (next) focusKey(next.key);
		} else if (event.key === "ArrowUp") {
			event.preventDefault();
			const prev = flat[index - 1];
			if (prev) focusKey(prev.key);
		} else if (event.key === "Home") {
			event.preventDefault();
			const first = flat[0];
			if (first) focusKey(first.key);
		} else if (event.key === "End") {
			event.preventDefault();
			const last = flat[flat.length - 1];
			if (last) focusKey(last.key);
		} else if (event.key === "ArrowRight") {
			event.preventDefault();
			if (row.hasChildren && !expandedKeys.has(row.key)) {
				onToggle(row.key);
			} else if (row.hasChildren && expandedKeys.has(row.key)) {
				const child = flat[index + 1];
				if (child?.parentKey === row.key) focusKey(child.key);
			}
		} else if (event.key === "ArrowLeft") {
			event.preventDefault();
			if (row.hasChildren && expandedKeys.has(row.key)) {
				onToggle(row.key);
			} else if (row.parentKey) {
				focusKey(row.parentKey);
			}
		} else if (event.key === "Enter" || event.key === " ") {
			event.preventDefault();
			onSelect(row.key);
		}
	}

	return (
		<div
			aria-label={ariaLabel}
			className={cn("ui-tree", className)}
			role="tree"
		>
			{nodes.map((node, index) => (
				<TreeBranch
					activeKey={activeKey}
					depth={0}
					expandedKeys={expandedKeys}
					isLast={index === nodes.length - 1}
					key={node.key}
					node={node}
					onFocusKey={setActiveKeyState}
					onKeyDown={handleKeyDown}
					onSelect={onSelect}
					onToggle={onToggle}
					registerRow={(key, el) => {
						if (el) rowRefs.current.set(key, el);
						else rowRefs.current.delete(key);
					}}
					selectedKey={selectedKey}
					showLine={showLine}
					trail={[]}
				/>
			))}
		</div>
	);
}

function TreeBranch({
	node,
	depth,
	isLast,
	trail,
	activeKey,
	selectedKey,
	expandedKeys,
	showLine,
	registerRow,
	onFocusKey,
	onKeyDown,
	onSelect,
	onToggle,
}: {
	node: TreeNodeData;
	depth: number;
	isLast: boolean;
	trail: readonly boolean[];
	activeKey: string | null;
	selectedKey?: string;
	expandedKeys: ReadonlySet<string>;
	showLine: boolean;
	registerRow: (key: string, el: HTMLDivElement | null) => void;
	onFocusKey: (key: string) => void;
	onKeyDown: (key: string, event: KeyboardEvent) => void;
	onSelect: (key: string) => void;
	onToggle: (key: string) => void;
}) {
	const hasChildren = Boolean(node.children?.length);
	const expanded = hasChildren && expandedKeys.has(node.key);
	const selected = selectedKey === node.key;
	const nextTrail = [...trail, !isLast];

	return (
		<>
			<div
				aria-expanded={hasChildren ? expanded : undefined}
				aria-level={depth + 1}
				aria-selected={selected}
				className="ui-tree-row"
				onClick={() => onSelect(node.key)}
				onFocus={() => onFocusKey(node.key)}
				onKeyDown={(e) => onKeyDown(node.key, e)}
				ref={(el) => registerRow(node.key, el)}
				role="treeitem"
				style={{
					height: ROW_HEIGHT,
					paddingInlineStart: depth * INDENT,
				}}
				tabIndex={activeKey === node.key ? 0 : -1}
			>
				{showLine && depth > 0 && (
					<svg
						aria-hidden="true"
						className="ui-tree-guide"
						height={ROW_HEIGHT}
						width={depth * INDENT}
					>
						<path d={guidePath(depth, isLast, trail, INDENT, ROW_HEIGHT)} />
					</svg>
				)}
				<button
					aria-hidden="true"
					className={cn(
						"ui-tree-switcher",
						!hasChildren && "ui-tree-switcher-leaf",
					)}
					onClick={(e) => {
						e.stopPropagation();
						if (hasChildren) onToggle(node.key);
					}}
					tabIndex={-1}
					type="button"
				>
					<Icon icon={ChevronRightIcon} size={14} />
				</button>
				<span className="ui-tree-label">{node.label}</span>
				{node.extra != null && (
					<span className="ui-tree-extra">{node.extra}</span>
				)}
			</div>
			{hasChildren && (
				<Collapsible.Root open={expanded}>
					<Collapsible.Panel className="ui-collapsible-panel">
						{node.children?.map((child, index) => (
							<TreeBranch
								activeKey={activeKey}
								depth={depth + 1}
								expandedKeys={expandedKeys}
								isLast={index === (node.children?.length ?? 0) - 1}
								key={child.key}
								node={child}
								onFocusKey={onFocusKey}
								onKeyDown={onKeyDown}
								onSelect={onSelect}
								onToggle={onToggle}
								registerRow={registerRow}
								selectedKey={selectedKey}
								showLine={showLine}
								trail={nextTrail}
							/>
						))}
					</Collapsible.Panel>
				</Collapsible.Root>
			)}
		</>
	);
}
