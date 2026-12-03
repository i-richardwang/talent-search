/**
 * 组织：部门路径从最上一级（集团）写到一个部门，级与级之间是 `ORG_SEPARATOR`。账号的数据范围
 * 是几个组织，连同它们下面的各级（`db/schema.ts` 的 `MEMBERS`）。
 */

/** 部门路径里级与级之间的分隔，如「示例科技>技术中心>平台技术部」。 */
export const ORG_SEPARATOR = ">";

/** 规范的写法：每一级去掉首尾空白，空的级不算。 */
export const orgPathOf = (raw: string) =>
	raw
		.split(ORG_SEPARATOR)
		.map((level) => level.trim())
		.filter(Boolean)
		.join(ORG_SEPARATOR);

/** `path` 是 `org` 本身，或在它下面。 */
export const within = (path: string, org: string) =>
	`${path}${ORG_SEPARATOR}`.startsWith(`${org}${ORG_SEPARATOR}`);

/** 组织的名字：路径的最后一级。 */
export const orgName = (path: string) =>
	path.slice(path.lastIndexOf(ORG_SEPARATOR) + 1);

/** 面向界面的可读组织路径：把内部存储分隔符转为 ` / `。 */
export const orgLabel = (path: string) => path.split(ORG_SEPARATOR).join(" / ");

/**
 * 一个账号的几个组织：每个规范化，去掉重复的和被另一个包含的（选了集团再选它下面的部门，
 * 范围还是集团）。一个都没有、或有一个是空的为 null。
 */
export function orgsOf(raws: readonly string[]): string[] | null {
	const paths = raws.map(orgPathOf);
	if (paths.length === 0 || paths.some((p) => !p)) return null;
	const unique = [...new Set(paths)];
	return unique
		.filter((p) => !unique.some((other) => other !== p && within(p, other)))
		.sort();
}

/** 组织树上的一个节点：路径和名字。 */
export type OrgNode = {
	path: string;
	name: string;
};

/**
 * 由此刻有人的部门路径拼出组织树，连同它们的各级上级，按树的先序排：上级在前，
 * 下级按名字跟在后面。
 */
export function orgTree(paths: readonly string[]): OrgNode[] {
	const all = new Set<string>();
	for (const path of paths) {
		const levels = path.split(ORG_SEPARATOR);
		for (let i = 1; i <= levels.length; i++) {
			all.add(levels.slice(0, i).join(ORG_SEPARATOR));
		}
	}
	return [...all]
		.map((path) => ({ path, name: orgName(path) }))
		.sort((a, b) => {
			const x = a.path.split(ORG_SEPARATOR);
			const y = b.path.split(ORG_SEPARATOR);
			for (let i = 0; i < Math.min(x.length, y.length); i++) {
				const order = (x[i] as string).localeCompare(
					y[i] as string,
					"zh-Hans-CN",
				);
				if (order !== 0) return order;
			}
			return x.length - y.length;
		});
}
