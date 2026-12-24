"use client";

import { Autocomplete } from "@base-ui/react/autocomplete";
import { type ComponentProps, type ReactNode, useRef } from "react";
import { defaultPortalContainer } from "#/components/ui/floating";
import { type InputVariant, inputVariants } from "#/components/ui/input";
import { cn } from "#/kernel/utils";

export interface AutoCompleteOption {
	/** 选项的身份；填进框里的字可以相同，身份不能相同。 */
	id: string;
	label: ReactNode;
	value: string;
}

type RootProps = ComponentProps<typeof Autocomplete.Root>;

const containsText = (item: unknown, query: string) =>
	(item as AutoCompleteOption).value
		.toLowerCase()
		.includes(query.trim().toLowerCase());

interface AutoCompleteProps<Option extends AutoCompleteOption>
	extends Pick<
		RootProps,
		"filter" | "onItemHighlighted" | "onOpenChange" | "open"
	> {
	value: string;
	onChange: (text: string) => void;
	/** 点选或回车选中一项；不给时把它的字填进框里。 */
	onSelect?: (option: Option) => void;
	options: Option[];
	placeholder: string;
	suffix?: ReactNode;
	"aria-label"?: string;
	className?: string;
	variant?: InputVariant;
}

export function AutoComplete<Option extends AutoCompleteOption>({
	options,
	onChange,
	onSelect = (option) => onChange(option.value),
	placeholder,
	suffix,
	"aria-label": ariaLabel,
	className,
	variant,
	filter = containsText,
	...rest
}: AutoCompleteProps<Option>) {
	const anchorRef = useRef<HTMLDivElement>(null);

	return (
		<Autocomplete.Root
			filter={filter}
			itemToStringValue={(item) => (item as Option).id}
			items={options}
			onValueChange={(text, { reason }) => {
				if (reason !== "item-press") return onChange(text);
				const picked = options.find((option) => option.id === text);
				if (picked) onSelect(picked);
			}}
			openOnInputClick
			{...rest}
		>
			<div
				className={cn(inputVariants({ variant }), className)}
				ref={anchorRef}
			>
				<Autocomplete.Input
					aria-label={ariaLabel}
					className="ui-input-input"
					placeholder={placeholder}
				/>
				{suffix && <span className="ui-input-slot">{suffix}</span>}
			</div>
			<Autocomplete.Portal container={defaultPortalContainer()}>
				<Autocomplete.Positioner
					anchor={anchorRef}
					className="ui-dropdown-menu-positioner"
					sideOffset={4}
				>
					<Autocomplete.Popup className="ui-dropdown-menu-popup ui-auto-complete-popup">
						<Autocomplete.List className="ui-auto-complete-list">
							{(item: Option) => (
								<Autocomplete.Item
									className="ui-dropdown-menu-item"
									key={item.id}
									value={item}
								>
									{item.label}
								</Autocomplete.Item>
							)}
						</Autocomplete.List>
					</Autocomplete.Popup>
				</Autocomplete.Positioner>
			</Autocomplete.Portal>
		</Autocomplete.Root>
	);
}
