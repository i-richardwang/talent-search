import { type ReactNode, useEffect, useEffectEvent } from "react";
import {
	DetailBack,
	DetailClose,
	NavHeader,
	NavHeaderTitle,
} from "#/components/ui/app-layout";
import { isEditableTarget, matchesHotkey } from "#/components/ui/hotkey";
import { Text } from "#/components/ui/text";

export const DETAIL_LABEL_WIDTH = 96;

export const DETAIL_OVERLAY =
	'[role="dialog"],[role="alertdialog"],[role="listbox"],[role="menu"]';

/** 一条记录的详情，放在 WorkspaceSplit 的详情栏里；Esc 关闭，打字或有弹层开着时让给它们。 */
export function DetailDrawer({
	extra,
	close,
	title,
	description,
	children,
}: {
	extra?: ReactNode;
	close: () => void;
	title: ReactNode;
	description?: ReactNode;
	children: ReactNode;
}) {
	const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
		if (!matchesHotkey(event, "esc")) return;
		if (isEditableTarget(document.activeElement)) return;
		if (document.querySelector(DETAIL_OVERLAY)) return;
		event.preventDefault();
		close();
	});
	useEffect(() => {
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, []);

	return (
		<section
			aria-label={typeof title === "string" ? title : "详情"}
			className="flex min-h-0 flex-1 flex-col overflow-hidden bg-container"
		>
			<NavHeader
				className="border-b border-border-secondary"
				left={
					<>
						<DetailBack onClick={close} title="返回列表" />
						<NavHeaderTitle as="h2">{title}</NavHeaderTitle>
					</>
				}
				right={
					<>
						{extra}
						<DetailClose onClick={close} />
					</>
				}
			/>
			<div className="ui-drawer-content">
				<div className="ui-drawer-body-content">
					<div className="flex flex-col gap-6">
						{description}
						{children}
					</div>
				</div>
			</div>
		</section>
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
