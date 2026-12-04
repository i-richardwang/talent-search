/**
 * 测试预加载：替代 Vite 的 import.meta.glob，从磁盘读取令牌 CSS 源文件。
 * 并行测试时 Bun 插件的 onLoad 不会触发，因此改用绝对路径的 build.module 注册。
 */
import { resolve } from "node:path";
import { readTokenSources } from "../scripts/design-system/server/token-sources";

// 仅声明最小 Bun 插件接口，避免引入全局 Bun 类型导致业务代码的 typeof fetch 声明变化
interface RuntimePlugins {
	plugin(options: {
		name: string;
		setup(build: {
			module(
				specifier: string,
				load: () => { contents: string; loader: "js" },
			): void;
		}): void;
	}): void;
}

const runtime = (globalThis as { Bun?: RuntimePlugins }).Bun;
if (!runtime) throw new Error("预加载要在 Bun 里跑");

runtime.plugin({
	name: "design-system-sources",
	setup(build) {
		build.module(
			resolve(
				import.meta.dirname,
				"../scripts/design-system/shared/source-files.ts",
			),
			() => ({
				contents: `export const sources = ${JSON.stringify(readTokenSources())};`,
				loader: "js",
			}),
		);
	},
});
