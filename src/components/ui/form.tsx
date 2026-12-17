"use client";

import { Field } from "@base-ui/react/field";
import { Form as BaseForm } from "@base-ui/react/form";
import {
	createContext,
	type ReactNode,
	use,
	useSyncExternalStore,
} from "react";
import { cn } from "#/kernel/utils";

type FormLayout = "horizontal" | "vertical";

// 需与 form.css 中的媒体查询断点保持一致。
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
	desc?: ReactNode;
	error?: ReactNode;
	label?: ReactNode;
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
