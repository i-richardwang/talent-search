import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Plugin } from "vite";

/*
 * 设计系统没有服务端。RPC 模块在解析时换成虚拟模块，依赖扫描也不会进入数据库与端点。
 * 清单与联系流程读写预览页的内存样例，其余 RPC 走组件自己的出错分支。
 */

const FUNCTIONS = /\/src\/server\/(?:(?:auth|talent|list)-)?functions\.ts$/;
const PREFIX = "\0design-system-stub:";

export function stubsPlugin(): Plugin {
	return {
		enforce: "pre",
		async resolveId(source, importer) {
			if (source.startsWith(PREFIX)) return source;
			const resolved = await this.resolve(source, importer, { skipSelf: true });
			if (resolved && FUNCTIONS.test(resolved.id)) return PREFIX + resolved.id;
		},
		load(id) {
			if (!id.startsWith(PREFIX)) return;
			const names = [
				...readFileSync(id.slice(PREFIX.length), "utf8").matchAll(
					/^export const (\w+) = createServerFn\b/gm,
				),
			].map(([, name]) => name);
			const fixture = id.endsWith("/list-functions.ts")
				? {
						file: "sourcing",
						names: [
							"loadChoices",
							"loadLists",
							"loadListOrganizations",
							"saveList",
						],
					}
				: id.endsWith("/talent-functions.ts")
					? {
							file: "contacts",
							names: [
								"draftTouch",
								"recordTouch",
								"reviseTouch",
								"addMember",
								"poolOptions",
								"setPersonOwner",
								"loadOwnerCandidates",
								"loadOperationsOverview",
							],
						}
					: null;
			return names
				.map((name) =>
					name && fixture?.names.includes(name)
						? `export { ${name} } from ${JSON.stringify(fileURLToPath(new URL(`../preview/samples/${fixture.file}.ts`, import.meta.url)))};`
						: `export const ${name} = () => Promise.reject(new Error("设计系统不连服务端"));`,
				)
				.join("\n");
		},
		name: "design-system-server-stubs",
	};
}
