"use client";

import { Toolbar as ToolbarPrimitive } from "@base-ui/react/toolbar";
import { XIcon } from "lucide-react";
import type { ReactNode } from "react";
import { ActionIcon } from "#/components/ui/action-icon";

export function Toolbar({
	"aria-label": ariaLabel,
	children,
	clearHotkey,
	count,
	onClear,
}: {
	"aria-label": string;
	children?: ReactNode;
	clearHotkey?: string;
	count: number;
	onClear: () => void;
}) {
	return (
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

// 供 native-button.ts 识别为原生 <button> 触发器。
export function ToolbarButton(props: ToolbarPrimitive.Button.Props) {
	return <ToolbarPrimitive.Button {...props} />;
}

ToolbarButton.displayName = "ToolbarButton";
