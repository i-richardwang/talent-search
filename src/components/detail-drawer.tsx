import { type ReactNode, use, useState } from "react";
import { Drawer } from "#/components/ui/drawer";
import { Text } from "#/components/ui/text";
import { ContentDrawerAnchor, useNavDocked } from "./ui/app-layout";

export const DETAIL_LABEL_WIDTH = 96;

/** 关闭时先置 open=false 播放滑出动画，待 afterClose 再执行路由返回，避免直接卸载导致动画缺失。 */
export function DetailDrawer({
	width = "var(--container-detail-wide)",
	embedded,
	extra,
	close,
	title,
	description,
	children,
}: {
	width?: string;
	embedded?: boolean;
	extra?: ReactNode;
	close: () => void;
	title: ReactNode;
	description?: ReactNode;
	children: ReactNode;
}) {
	const anchor = use(ContentDrawerAnchor);
	const docked = useNavDocked();
	const [open, setOpen] = useState(true);
	return (
		<Drawer
			container={docked ? anchor : null}
			embedded={embedded}
			afterClose={close}
			extra={extra}
			onClose={() => setOpen(false)}
			open={open}
			title={title}
			width={width}
		>
			{embedded ? (
				children
			) : (
				<div className="flex flex-col gap-6">
					{description}
					{children}
				</div>
			)}
		</Drawer>
	);
}

export function DetailSection({
	title,
	children,
}: {
	title: string;
	children: ReactNode;
}) {
	return (
		<section className="flex flex-col gap-2">
			<h3>
				<Text size="sm" type="secondary" weight="medium">
					{title}
				</Text>
			</h3>
			{children}
		</section>
	);
}
