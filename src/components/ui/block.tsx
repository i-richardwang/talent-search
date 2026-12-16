import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import { cn } from "#/kernel/utils";
import { Flexbox, type FlexboxProps } from "./flex";

interface BlockProps extends FlexboxProps {
	clickable?: boolean;
	selected?: boolean;
	shadow?: boolean;
	variant?: "filled" | "outlined" | "borderless";
}

export function Block({
	className,
	variant = "filled",
	shadow,
	clickable,
	selected,
	...rest
}: BlockProps) {
	return (
		<Flexbox
			className={cn(
				"ui-block",
				`ui-block-${variant}`,
				clickable && ["ui-block-clickable", `ui-block-clickable-${variant}`],
				shadow && "ui-block-shadow",
				selected && "ui-block-selected",
				className,
			)}
			{...rest}
		/>
	);
}

/** 铺满 clickable Block 的整块链接；勿在覆盖层内放置其他交互控件。 */
export function BlockLink({
	className,
	render,
	...props
}: useRender.ComponentProps<"a">) {
	return useRender({
		defaultTagName: "a",
		props: mergeProps<"a">(props, {
			className: cn("ui-block-link", className),
		}),
		render,
	});
}
