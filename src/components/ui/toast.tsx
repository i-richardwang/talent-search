"use client";

import { Toast as BaseToast } from "@base-ui/react/toast";
import {
	CircleCheck,
	CircleX,
	type LucideIcon,
	TriangleAlert,
	X,
} from "lucide-react";
import type { ReactNode } from "react";
import { defaultPortalContainer } from "#/components/ui/floating";
import { Icon } from "#/components/ui/icon";
import { cn } from "#/kernel/utils";

type ToastType = "success" | "warning" | "error";

interface ToastAction {
	label: ReactNode;
	onClick?: () => void;
}

interface ToastOptions {
	actions?: ToastAction[];
	description?: ReactNode;
	/** 相同 id 的通知会原地更新并重置计时。 */
	id?: string;
	title?: ReactNode;
}

interface ToastData {
	actions?: ToastAction[];
}

type ToastInput = ToastOptions | string;

const DURATION = 5000;
const LIMIT = 5;

const manager = BaseToast.createToastManager<ToastData>();

const ICONS: Record<ToastType, LucideIcon> = {
	error: CircleX,
	success: CircleCheck,
	warning: TriangleAlert,
};

function add(type: ToastType, input: ToastInput) {
	const options: ToastOptions =
		typeof input === "string" ? { description: input } : input;
	manager.add({
		data: { actions: options.actions },
		description: options.description,
		id: options.id,
		title: options.title,
		type,
	});
}

export const toast = {
	error: (input: ToastInput) => add("error", input),
	success: (input: ToastInput) => add("success", input),
	warning: (input: ToastInput) => add("warning", input),
};

function CloseButton() {
	return (
		<BaseToast.Close aria-label="关闭" className="ui-toast-close">
			<X size={14} />
		</BaseToast.Close>
	);
}

function ToastItem({ item }: { item: BaseToast.Root.ToastObject<ToastData> }) {
	const type = item.type as ToastType;
	const actions = item.data?.actions;
	return (
		<BaseToast.Root
			className="ui-toast"
			data-type={type}
			swipeDirection={["down", "right"]}
			toast={item}
		>
			<BaseToast.Content className="ui-toast-content">
				<div className="ui-toast-body">
					<span className="ui-toast-icon">
						<Icon icon={ICONS[type]} size={18} />
					</span>
					<div className="ui-toast-main">
						{item.title ? (
							<>
								<div className="ui-toast-title-row">
									<BaseToast.Title className="ui-toast-title">
										{item.title}
									</BaseToast.Title>
									<CloseButton />
								</div>
								{item.description && (
									<BaseToast.Description className="ui-toast-description">
										{item.description}
									</BaseToast.Description>
								)}
							</>
						) : (
							item.description && (
								<div className="ui-toast-title-row">
									<BaseToast.Description
										className={cn(
											"ui-toast-description",
											"ui-toast-description-standalone",
										)}
									>
										{item.description}
									</BaseToast.Description>
									<CloseButton />
								</div>
							)
						)}
						{actions && actions.length > 0 && (
							<div className="ui-toast-actions">
								{actions.map((action, index) => (
									<BaseToast.Action
										className="ui-toast-action"
										// biome-ignore lint/suspicious/noArrayIndexKey: 按钮的先后就是身份
										key={index}
										onClick={action.onClick}
									>
										{action.label}
									</BaseToast.Action>
								))}
							</div>
						)}
					</div>
				</div>
			</BaseToast.Content>
		</BaseToast.Root>
	);
}

function ToastList() {
	const { toasts } = BaseToast.useToastManager<ToastData>();
	return toasts.map((item) => <ToastItem item={item} key={item.id} />);
}

export function Toaster() {
	return (
		<BaseToast.Provider limit={LIMIT} timeout={DURATION} toastManager={manager}>
			<BaseToast.Portal container={defaultPortalContainer()}>
				<BaseToast.Viewport className="ui-toast-viewport">
					<ToastList />
				</BaseToast.Viewport>
			</BaseToast.Portal>
		</BaseToast.Provider>
	);
}
