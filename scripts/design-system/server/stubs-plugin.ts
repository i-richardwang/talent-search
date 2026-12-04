import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Plugin } from "vite";

// 在 resolve 阶段以虚拟模块替换 RPC 入口，阻断 Vite 依赖扫描进入数据库与服务端代码。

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
								"loadPoolAssignees",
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
