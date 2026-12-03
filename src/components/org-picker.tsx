import { RotateCwIcon, SearchIcon } from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";
import { Block } from "#/components/ui/block";
import { Button } from "#/components/ui/button";
import { Icon } from "#/components/ui/icon";
import { Input } from "#/components/ui/input";
import { ScrollArea } from "#/components/ui/scroll-area";
import { Skeleton } from "#/components/ui/skeleton";
import { Tree, type TreeDataNode } from "#/components/ui/tree";
import { ORG_SEPARATOR, type OrgNode, orgLabel, within } from "#/lib/org";

/** 找组织时最多列几个；再多就该多写几个字。 */
const FOUND_MAX = 50;

/** 选了哪些组织；改了交回整份。 */
type Choice = {
	value: readonly string[];
	onChange: (orgs: string[]) => void;
	disabled?: boolean;
	single?: boolean;
};

type DirectoryResult =
	| { tree: OrgNode[]; error?: never }
	| { tree: null; error: string };

/**
 * 给 `OrgPicker` 取组织树：`picker` 是交给它的 `tree`、`error` 和 `onRetry`。`eager` 为假时等
 * `request()` 才取，用在要先选「组织共享」才用得上组织的表单。重取或卸载之后，在途的那一次
 * 回来也不用。
 */
export function useOrganizationDirectory(
	load: () => Promise<OrgNode[]>,
	eager = true,
) {
	const [attempt, setAttempt] = useState(eager ? 1 : 0);
	const [completed, setCompleted] = useState<{
		attempt: number;
		result: DirectoryResult;
	}>();
	const read = useEffectEvent(load);

	useEffect(() => {
		if (!attempt) return;
		let current = true;
		void read().then(
			(tree) => {
				if (current) setCompleted({ attempt, result: { tree } });
			},
			() => {
				if (current)
					setCompleted({
						attempt,
						result: { tree: null, error: "组织目录未能加载，请重试" },
					});
			},
		);
		return () => {
			current = false;
		};
	}, [attempt]);

	const result = completed?.attempt === attempt ? completed.result : undefined;
	return {
		request: () => setAttempt((current) => current || 1),
		picker: {
			tree: result?.tree ?? null,
			error: result?.error,
			onRetry: () => setAttempt((current) => current + 1),
		},
	};
}

/**
 * 组织树选择器。多选用于账号的数据范围，勾上一个组织就连同它下面的各级（下面的各级跟着
 * 勾上、不能单独取消）；`single` 时点一行选中一个部门。上面的框按名字找，找到的平铺、
 * 写完整路径；`tree` 为 null 且无 `error` 时画骨架占位，`error` 存在时给出失败原因与重试入口。
 * 底下一行写选了哪些组织：收起的分支里勾上的也看得到。
 */
export function OrgPicker({
	tree,
	value,
	onChange,
	disabled = false,
	single = false,
	error = null,
	onRetry,
}: Choice & {
	tree: OrgNode[] | null;
	error?: string | null;
	onRetry?: () => void;
}) {
	const [q, setQ] = useState("");
	return (
		<div className="flex flex-col gap-2">
			<Input
				aria-label="搜索组织"
				disabled={disabled || !tree}
				onChange={(event) => setQ(event.target.value)}
				placeholder="搜索组织"
				prefix={<Icon icon={SearchIcon} size="small" />}
				value={q}
			/>
			<Block className="overflow-hidden" variant="outlined">
				<ScrollArea
					className="max-h-64"
					scrollFade
					viewportProps={{
						className: "data-has-overflow-y:overscroll-y-contain",
					}}
				>
					<div className="p-1">
						{tree ? (
							<OrgTree
								disabled={disabled}
								needle={q.trim().toLowerCase()}
								onChange={onChange}
								single={single}
								tree={tree}
								value={value}
							/>
						) : error ? (
							<div className="flex flex-col items-center gap-2 px-4 py-6 text-center">
								<p className="text-error text-sm">{error}</p>
								{onRetry && (
									<Button
										disabled={disabled}
										icon={RotateCwIcon}
										onClick={onRetry}
										size="small"
									>
										重新加载
									</Button>
								)}
							</div>
						) : (
							[0, 1, 2].map((i) => (
								<div className="px-2 py-1.5" key={i}>
									<Skeleton height="1rem" width={`${60 - i * 12}%`} />
								</div>
							))
						)}
					</div>
				</ScrollArea>
			</Block>
			<p className="text-fg-secondary text-xs">
				{value.length > 0
					? value.map(orgLabel).join("、")
					: single
						? "请选择一个部门"
						: "至少选一个组织；选最上一级就是全部有部门的人"}
			</p>
		</div>
	);
}

const parentOf = (path: string) =>
	path.includes(ORG_SEPARATOR)
		? path.slice(0, path.lastIndexOf(ORG_SEPARATOR))
		: null;

/**
 * 没在找的时候按树排、默认展开最上一级；在找的时候平铺找到的组织，写完整路径。
 * 多选时被勾上的上级盖住的各级画成勾上、不能单独取消。
 */
function OrgTree({
	tree,
	needle,
	single,
	value,
	onChange,
	disabled,
}: Choice & { tree: OrgNode[]; needle: string }) {
	const paths = new Set(tree.map((n) => n.path));
	const isRoot = (n: OrgNode) => !paths.has(parentOf(n.path) ?? "");
	const covered = (path: string) =>
		value.some((org) => org !== path && within(path, org));
	const nodeOf = (n: OrgNode, title: string): TreeDataNode => ({
		disabled: !single && covered(n.path),
		key: n.path,
		title: <span className="truncate">{title}</span>,
	});
	const found = needle
		? tree.filter((n) => n.name.toLowerCase().includes(needle))
		: null;

	if ((found ?? tree).length === 0)
		return (
			<p className="px-2 py-1.5 text-fg-secondary text-sm">
				{found ? "没有这个名字的组织" : "人才库里还没有组织"}
			</p>
		);

	let treeData: TreeDataNode[];
	if (found) {
		treeData = found
			.slice(0, FOUND_MAX)
			.map((n) => nodeOf(n, orgLabel(n.path)));
	} else {
		const children = new Map<string, TreeDataNode[]>();
		const build = (n: OrgNode): TreeDataNode => ({
			...nodeOf(n, n.name),
			children: children.get(n.path),
		});
		// 先序排的树倒着走，下级总在上级之前建好。
		const built = new Map<string, TreeDataNode>();
		for (const n of [...tree].reverse()) {
			const node = build(n);
			built.set(n.path, node);
			const parent = parentOf(n.path);
			if (parent && paths.has(parent))
				children.set(parent, [node, ...(children.get(parent) ?? [])]);
		}
		treeData = tree.filter(isRoot).flatMap((n) => built.get(n.path) ?? []);
	}

	return (
		<>
			<Tree
				aria-label="组织"
				checkable={!single}
				checkedKeys={
					single
						? undefined
						: tree
								.map((n) => n.path)
								.filter((path) => value.some((org) => within(path, org)))
				}
				defaultExpandedKeys={tree.filter(isRoot).map((n) => n.path)}
				disabled={disabled}
				onCheck={(_, { checked, node }) =>
					onChange(
						checked
							? [...value.filter((org) => !within(org, node.key)), node.key]
							: value.filter((org) => org !== node.key),
					)
				}
				onSelect={(_, { node }) => onChange([node.key])}
				selectedKeys={single ? value : undefined}
				treeData={treeData}
			/>
			{found && found.length > FOUND_MAX && (
				<p className="px-2 py-1.5 text-fg-secondary text-xs">
					还有 {found.length - FOUND_MAX} 个，多写几个字再找
				</p>
			)}
		</>
	);
}
