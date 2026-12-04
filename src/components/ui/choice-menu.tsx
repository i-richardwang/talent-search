import { Menu } from "@base-ui/react/menu";
import type { LucideIcon } from "lucide-react";
import type { ReactElement } from "react";
import {
	DropdownMenuPopup,
	DropdownMenuPortal,
	DropdownMenuPositioner,
	DropdownMenuRadioGroup,
	DropdownMenuRoot,
	DropdownMenuTrigger,
} from "./dropdown-menu";
import { Icon } from "./icon";

export interface ChoiceMenuOption<T extends string> {
	value: T;
	label: string;
	desc: string;
	icon: LucideIcon;
}

export function ChoiceMenu<T extends string>({
	value,
	onValueChange,
	options,
	children,
}: {
	value: T;
	onValueChange: (value: T) => void;
	options: readonly ChoiceMenuOption<T>[];
	children: ReactElement;
}) {
	return (
		<DropdownMenuRoot>
			<DropdownMenuTrigger>{children}</DropdownMenuTrigger>
			<DropdownMenuPortal>
				<DropdownMenuPositioner>
					<DropdownMenuPopup className="ui-choice-menu">
						<DropdownMenuRadioGroup
							className="ui-choice-menu-group"
							onValueChange={(next) => onValueChange(next as T)}
							value={value}
						>
							{options.map((option) => (
								<Menu.RadioItem
									className="ui-choice-menu-option"
									key={option.value}
									label={option.label}
									value={option.value}
								>
									<span className="ui-choice-menu-icon">
										<Icon icon={option.icon} size={16} />
									</span>
									<span className="ui-choice-menu-text">
										<span className="ui-choice-menu-label">{option.label}</span>
										<span className="ui-choice-menu-desc">{option.desc}</span>
									</span>
								</Menu.RadioItem>
							))}
						</DropdownMenuRadioGroup>
					</DropdownMenuPopup>
				</DropdownMenuPositioner>
			</DropdownMenuPortal>
		</DropdownMenuRoot>
	);
}
