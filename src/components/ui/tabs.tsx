"use client";

import { Tabs as TabsPrimitive } from "@base-ui/react/tabs";
import type { ReactNode } from "react";
import { cn } from "#/lib/utils";

/*
 * 一排标签：rounded（胶囊滑块，缺省）用于一处内容的几个版本或几个视图，square（底线）用于
 * 一栏里的几块内容，`extra` 放在底线右端。只切换，不带面板：内容由调用处按 `activeKey` 渲染。
 * 滑块在水合前按选中项定位。
 */

interface TabsItem {
	key: string;
	label: ReactNode;
}

export interface TabsProps {
	activeKey: string;
	className?: string;
	extra?: ReactNode;
	items: TabsItem[];
	onChange: (key: string) => void;
	variant?: "square" | "rounded";
}

export function Tabs({
	activeKey,
	className,
	extra,
	items,
	onChange,
	variant = "rounded",
}: TabsProps) {
	return (
		<TabsPrimitive.Root
			className={cn("ui-tabs", className)}
			onValueChange={(next: string | null) => {
				if (next != null) onChange(next);
			}}
			value={activeKey}
		>
			<TabsPrimitive.List
				className={cn("ui-tabs-list", `ui-tabs-list-${variant}`)}
			>
				<TabsPrimitive.Indicator
					className={cn("ui-tabs-indicator", `ui-tabs-indicator-${variant}`)}
					renderBeforeHydration
				/>
				{items.map((item) => (
					<TabsPrimitive.Tab
						className={cn("ui-tabs-tab", `ui-tabs-tab-${variant}`)}
						key={item.key}
						value={item.key}
					>
						{item.label}
					</TabsPrimitive.Tab>
				))}
				{extra != null && <div className="ui-tabs-extra">{extra}</div>}
			</TabsPrimitive.List>
		</TabsPrimitive.Root>
	);
}
