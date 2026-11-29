"use client";

import { Field } from "@base-ui/react/field";
import { Form as BaseForm } from "@base-ui/react/form";
import {
	createContext,
	type ReactNode,
	use,
	useSyncExternalStore,
} from "react";
import { cn } from "#/lib/utils";

/*
 * 表单与字段（`Form.Field`）。默认窄屏上下排、宽屏左右排；layout="vertical" 用于连续填写的紧凑表单。
 * 窄屏断点和 form.css 的同一个。
 */

type FormLayout = "horizontal" | "vertical";

const MOBILE = "(width < 36rem)";

function subscribeMobile(onChange: () => void) {
	const query = window.matchMedia(MOBILE);
	query.addEventListener("change", onChange);
	return () => query.removeEventListener("change", onChange);
}

function useMobile() {
	return useSyncExternalStore(
		subscribeMobile,
		() => window.matchMedia(MOBILE).matches,
		() => false,
	);
}

const FormLayoutContext = createContext<FormLayout>("horizontal");

interface FormProps
	extends Omit<BaseForm.Props, "render" | "className" | "style"> {
	className?: string;
	layout?: FormLayout;
}

function FormRoot({ className, layout, ...rest }: FormProps) {
	const mobile = useMobile();
	return (
		<FormLayoutContext value={layout ?? (mobile ? "vertical" : "horizontal")}>
			<BaseForm
				className={cn(
					"ui-form",
					layout === "vertical" && "ui-form-vertical",
					className,
				)}
				{...rest}
			/>
		</FormLayoutContext>
	);
}

interface FormFieldProps
	extends Omit<Field.Root.Props, "render" | "children" | "className"> {
	children?: ReactNode;
	className?: string;
	/** label 下方的一行说明。 */
	desc?: ReactNode;
	/** 受控校验提示；不传时由 Base UI 的 Field.Error 接管原生校验。 */
	error?: ReactNode;
	label?: ReactNode;
	/** 覆盖所属 Form 的排法，也允许在非单提交表单里直接按纵向排。 */
	layout?: FormLayout;
}

function FormField({
	children,
	className,
	desc,
	error,
	label,
	layout: layoutProp,
	...rest
}: FormFieldProps) {
	const inherited = use(FormLayoutContext);
	const layout = layoutProp ?? inherited;
	return (
		<Field.Root
			className={cn(
				"ui-form-field",
				layout === "vertical"
					? "ui-form-field-vertical"
					: "ui-form-field-horizontal",
				className,
			)}
			{...rest}
		>
			<Field.Label className="ui-form-field-label">
				<span className="ui-form-field-title">{label}</span>
				{desc && <small className="ui-form-field-desc">{desc}</small>}
			</Field.Label>
			<div
				className={cn(
					"ui-form-field-control",
					layout === "vertical" && "ui-form-field-control-vertical",
				)}
			>
				{children}
				{error ? (
					<p className="ui-form-field-error" role="alert">
						{error}
					</p>
				) : (
					<Field.Error className="ui-form-field-error" />
				)}
			</div>
		</Field.Root>
	);
}

export const Form = Object.assign(FormRoot, { Field: FormField });
