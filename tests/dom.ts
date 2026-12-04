/**
 * 挂载 happy-dom 全局窗口并启用 React act 环境。
 * 因 Bun 会先求值静态导入的 CJS 模块，测试文件须先导入本模块，再用动态 import 加载 react-dom 及组件。
 */
import { GlobalWindow } from "happy-dom";

const window = new GlobalWindow({ url: "http://localhost/" });
// 保留 JS 内置全局与运行时 console（happy-dom 的 console 缺少 React 依赖的方法）
const SKIP = new Set([
	"console",
	"constructor",
	"global",
	"globalThis",
	"NaN",
	"undefined",
]);

for (const key of Object.getOwnPropertyNames(window)) {
	if (SKIP.has(key)) continue;
	const descriptor = Object.getOwnPropertyDescriptor(window, key);
	if (!descriptor) continue;
	if (descriptor.value === window) descriptor.value = globalThis;
	if (Object.getOwnPropertyDescriptor(globalThis, key)?.configurable === false)
		continue;
	Object.defineProperty(globalThis, key, { ...descriptor, configurable: true });
}

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
