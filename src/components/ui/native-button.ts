import { isValidElement, type ReactNode } from "react";

// 通过 displayName 识别原生 <button> 封装组件，避免浮层与按钮间的循环依赖。
// 新增封装原生 <button> 的触发器组件时，须在此登记并设置 displayName。

const NATIVE_BUTTON_COMPONENTS = new Set([
	"ActionIcon",
	"AppNavIdentity",
	"ChatInputAction",
	"Button",
	"CopyButton",
	"FilterButton",
	"FilterChipTrigger",
	"ProgressTag",
	"ToolbarButton",
	"ValueTrigger",
]);

export function isNativeButtonElement(children: ReactNode): boolean {
	return isValidElement(children) && children.type === "button";
}

export function resolveNativeButton(
	children: ReactNode,
	nativeButton?: boolean,
): boolean | undefined {
	if (nativeButton !== undefined) return nativeButton;
	if (!isValidElement(children)) return undefined;
	if (typeof children.type === "string") return children.type === "button";
	const component = children.type as { displayName?: string };
	return NATIVE_BUTTON_COMPONENTS.has(component.displayName ?? "");
}
