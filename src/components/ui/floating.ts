"use client";

import { mergeProps } from "@base-ui/react/merge-props";
import {
	cloneElement,
	createContext,
	type ReactElement,
	type Ref,
	use,
} from "react";
import { isNativeButtonElement } from "#/components/ui/native-button";

/** 弹出层向下提供自身定位器作为子浮层的 portal 容器，使其随弹出层同层叠放与卸载。 */
export const FloatingLayerContext = createContext<HTMLElement | null>(null);

/** 显式指定默认 portal 容器为 document.body，避免 Base UI 自动嵌套进外层 portal；同属 --z-index-popup 的弹层按追加顺序自然层叠。 */
export const defaultPortalContainer = (): HTMLElement | undefined =>
	typeof document === "undefined" ? undefined : document.body;

export const useFloatingLayer = (): HTMLElement | null =>
	use(FloatingLayerContext);

function mergeRefs<T>(refs: (Ref<T> | undefined)[]) {
	return (node: T | null) => {
		const cleanups = refs.map((ref) => {
			if (typeof ref === "function") return ref(node);
			if (ref) ref.current = node;
			return undefined;
		});
		return () => {
			refs.forEach((ref, i) => {
				const cleanup = cleanups[i];
				if (typeof cleanup === "function") cleanup();
				else if (typeof ref === "function") ref(null);
				else if (ref) ref.current = null;
			});
		};
	};
}

type TriggerChildProps = Record<string, unknown> & { ref?: Ref<never> };

/** 合并 Base UI 触发器属性与 ref；仅对原生 <button> 透传 Base UI 的 type="button"，避免覆盖自定义组件的 type 属性。 */
export function triggerRender(children: ReactElement) {
	const child = children as ReactElement<TriggerChildProps>;
	return (props: object) => {
		const { ref, type, ...rest } = props as TriggerChildProps & {
			type?: string;
		};
		const own = isNativeButtonElement(child) ? { ...rest, type } : rest;
		return cloneElement(child, {
			...(mergeProps(child.props, own) as TriggerChildProps),
			ref: mergeRefs([child.props.ref, ref]),
		});
	};
}

export type Placement =
	| "top"
	| "bottom"
	| "bottomLeft"
	| "bottomRight"
	| "left";

export const placementMap: Record<
	Placement,
	{
		align: "start" | "center" | "end";
		side: "top" | "bottom" | "left";
	}
> = {
	bottom: { align: "center", side: "bottom" },
	bottomLeft: { align: "start", side: "bottom" },
	bottomRight: { align: "end", side: "bottom" },
	left: { align: "center", side: "left" },
	top: { align: "center", side: "top" },
};
