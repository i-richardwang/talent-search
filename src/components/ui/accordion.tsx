"use client";

import { Accordion as BaseAccordion } from "@base-ui/react/accordion";
import { Play } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";
import { cn } from "#/kernel/utils";

type AccordionRootProps = Omit<
	ComponentProps<typeof BaseAccordion.Root<string>>,
	"className" | "render" | "onValueChange"
> & {
	className?: string;
	onValueChange?: (value: string[]) => void;
};

export function AccordionRoot({
	className,
	multiple = true,
	onValueChange,
	...rest
}: AccordionRootProps) {
	return (
		<BaseAccordion.Root<string>
			className={cn("ui-accordion", className)}
			multiple={multiple}
			onValueChange={
				onValueChange ? (next) => onValueChange([...next]) : undefined
			}
			{...rest}
		/>
	);
}

type AccordionItemProps = Omit<
	ComponentProps<typeof BaseAccordion.Item>,
	"className" | "render"
>;

export function AccordionItem(props: AccordionItemProps) {
	return <BaseAccordion.Item className="ui-accordion-item" {...props} />;
}

type AccordionHeaderProps = Omit<
	ComponentProps<typeof BaseAccordion.Header>,
	"className" | "render"
>;

export function AccordionHeader(props: AccordionHeaderProps) {
	return <BaseAccordion.Header className="ui-accordion-header" {...props} />;
}

type AccordionTriggerProps = Omit<
	ComponentProps<typeof BaseAccordion.Trigger>,
	"className" | "render"
> & { className?: string };

export function AccordionTrigger({
	children,
	className,
	...rest
}: AccordionTriggerProps) {
	return (
		<BaseAccordion.Trigger
			className={cn("ui-accordion-trigger", className)}
			{...rest}
		>
			{children}
			<span aria-hidden="true" className="ui-accordion-indicator">
				<Play fill="currentColor" size={7} strokeWidth={1} />
			</span>
		</BaseAccordion.Trigger>
	);
}

type AccordionPanelProps = Omit<
	ComponentProps<typeof BaseAccordion.Panel>,
	"className" | "render"
> & {
	contentClassName?: string;
};

export function AccordionPanel({
	children,
	contentClassName,
	...rest
}: AccordionPanelProps) {
	return (
		<BaseAccordion.Panel className="ui-collapsible-panel" {...rest}>
			<div className={cn("ui-collapsible-content", contentClassName)}>
				{children}
			</div>
		</BaseAccordion.Panel>
	);
}

interface AccordionProps extends Omit<AccordionRootProps, "children"> {
	items: readonly { key: string; title: ReactNode; children?: ReactNode }[];
}

export function Accordion({ items, ...rest }: AccordionProps) {
	return (
		<AccordionRoot {...rest}>
			{items.map((item) => (
				<AccordionItem key={item.key} value={item.key}>
					<AccordionHeader>
						<AccordionTrigger>{item.title}</AccordionTrigger>
					</AccordionHeader>
					<AccordionPanel>{item.children}</AccordionPanel>
				</AccordionItem>
			))}
		</AccordionRoot>
	);
}
