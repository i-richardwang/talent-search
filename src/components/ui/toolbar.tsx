"use client";

import { Toolbar as ToolbarPrimitive } from "@base-ui/react/toolbar";
import { XIcon } from "lucide-react";
import type { ReactNode } from "react";
import { ActionIcon } from "#/components/ui/action-icon";

/*
 * 选了人之后浮在名单底部的批量操作条：吸在所在滚动区的底边、居中，左边写「已选 N 人」，
 * 右边隔一道竖线是清空。出现时淡入，减少动效时直接出现；一个都没选时调用处不渲染它。
 * 比所在区域宽时人数和清空不动，中间的动作横向滚动。
 * 左右方向键在 `ToolbarButton` 之间移动焦点；按钮由调用处经 `ToolbarButton` 的 `render` 交进来。
 */

export function Toolbar({
	"aria-label": ariaLabel,
	children,
	clearHotkey,
	count,
	onClear,
}: {
	"aria-label": string;
	/** 批量动作，排在人数和清空之间。 */
	children?: ReactNode;
	/** 清空另有快捷键时写在提示里。 */
	clearHotkey?: string;
	count: number;
	onClear: () => void;
}) {
	return (
		/* 通栏这一层不接鼠标，只有工具条自己接，不挡住它下面的名单行。 */
		<div className="ui-toolbar-dock">
			<ToolbarPrimitive.Root aria-label={ariaLabel} className="ui-toolbar">
				<span aria-live="polite" className="ui-toolbar-count">
					已选 <span className="tabular-nums">{count}</span> 人
				</span>
				<div className="ui-toolbar-actions">{children}</div>
				<ToolbarPrimitive.Separator className="ui-toolbar-separator" />
				<ToolbarPrimitive.Button
					onClick={onClear}
					render={
						<ActionIcon
							icon={XIcon}
							size="small"
							title="清空已选"
							tooltipProps={clearHotkey ? { hotkey: clearHotkey } : undefined}
						/>
					}
				/>
			</ToolbarPrimitive.Root>
		</div>
	);
}

/** 浮层触发器按 `displayName` 认出这是原生 `<button>`（见 `native-button.ts`）。 */
export function ToolbarButton(props: ToolbarPrimitive.Button.Props) {
	return <ToolbarPrimitive.Button {...props} />;
}

ToolbarButton.displayName = "ToolbarButton";
