import type { Sources } from "./tokens/css";

/** 须与 TOKEN_SOURCE_PATTERNS 保持一致；Vite 要求 import.meta.glob 参数为静态字面量。 */
const files = import.meta.glob<string>(
	["../../../src/styles.css", "../../../src/components/ui/*.css"],
	{ eager: true, import: "default", query: "?raw" },
);

export const sources: Sources = Object.fromEntries(
	Object.entries(files).map(([path, text]) => [
		path.replace(/^(\.\.\/)+/, ""),
		text,
	]),
);
