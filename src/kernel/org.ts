export const ORG_SEPARATOR = ">";

export const orgPathOf = (raw: string) =>
	raw
		.split(ORG_SEPARATOR)
		.map((level) => level.trim())
		.filter(Boolean)
		.join(ORG_SEPARATOR);

export const within = (path: string, org: string) =>
	`${path}${ORG_SEPARATOR}`.startsWith(`${org}${ORG_SEPARATOR}`);

export const orgName = (path: string) =>
	path.slice(path.lastIndexOf(ORG_SEPARATOR) + 1);

export const orgLabel = (path: string) => path.split(ORG_SEPARATOR).join(" / ");

export function orgsOf(raws: readonly string[]): string[] | null {
	const paths = raws.map(orgPathOf);
	if (paths.length === 0 || paths.some((p) => !p)) return null;
	const unique = [...new Set(paths)];
	return unique
		.filter((p) => !unique.some((other) => other !== p && within(p, other)))
		.sort();
}

export type OrgNode = {
	path: string;
	name: string;
};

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
