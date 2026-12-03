/**
 * 交互测试的浏览器：happy-dom 的窗口挂到全局，React 按测试环境处理 `act`。
 * react-dom 和组件在加载时就看有没有 DOM：测试文件先 import 这里，再用 `await import`
 * 加载它们（Bun 先求值静态导入的 CommonJS 模块，排在前面的 import 也赶不上）。
 * 每个测试文件各跑一个进程，挂上去的全局不会漏到别的文件。
 */
import { GlobalWindow } from "happy-dom";

const window = new GlobalWindow({ url: "http://localhost/" });
/** 语言本身的全局不换；控制台用运行时自己的，happy-dom 的缺几个 React 会调的方法。 */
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
	// 运行时自己定死的全局（例如 `Infinity`）两边是同一个值，留着不动
	if (Object.getOwnPropertyDescriptor(globalThis, key)?.configurable === false)
		continue;
	Object.defineProperty(globalThis, key, { ...descriptor, configurable: true });
}

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
