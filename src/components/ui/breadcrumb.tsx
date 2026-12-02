import { useRender } from "@base-ui/react/use-render";
import { ChevronRightIcon } from "lucide-react";
import { Fragment, type ReactElement, type ReactNode } from "react";
import { Icon } from "#/components/ui/icon";
import { cn } from "#/lib/utils";

type BreadcrumbItem = {
	key: string;
	label: ReactNode;
	/** 传入路由 `<Link>` 时用它作为触发节点。 */
	render?: ReactElement;
	onClick?: () => void;
};

function BreadcrumbLink({
	render,
	onClick,
	children,
}: {
	render?: ReactElement;
	onClick?: () => void;
	children: ReactNode;
}) {
	return useRender({
		defaultTagName: "button",
		props: {
			children,
			className:
				"focus-ring shrink-0 cursor-pointer rounded-xs border-0 bg-transparent p-0 text-fg-secondary text-sm transition-colors hover:text-fg",
			onClick,
			...(render ? {} : { type: "button" as const }),
		},
		render,
	});
}

/** 二级页与详情顶栏的轻量面包屑：上级可点击返回，末级显示当前对象名。 */
export function Breadcrumb({
	items,
	className,
}: {
	items: readonly BreadcrumbItem[];
	className?: string;
}) {
	return (
		<nav
			aria-label="页面路径"
			className={cn(
				"flex min-w-0 items-center gap-1.5 text-sm leading-none",
				className,
			)}
		>
			{items.map((item, index) => {
				const last = index === items.length - 1;
				return (
					<Fragment key={item.key}>
						{index > 0 && (
							<Icon
								aria-hidden
								className="shrink-0 text-fg-quaternary"
								icon={ChevronRightIcon}
								size={14}
							/>
						)}
						{last ? (
							<span className="min-w-0 truncate font-medium text-fg">
								{item.label}
							</span>
						) : item.render || item.onClick ? (
							<BreadcrumbLink onClick={item.onClick} render={item.render}>
								{item.label}
							</BreadcrumbLink>
						) : (
							<span className="shrink-0 text-fg-secondary">{item.label}</span>
						)}
					</Fragment>
				);
			})}
		</nav>
	);
}
