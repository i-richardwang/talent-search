import { useRender } from "@base-ui/react/use-render";
import { ChevronRightIcon } from "lucide-react";
import { Fragment, type ReactElement, type ReactNode } from "react";
import { Icon } from "#/components/ui/icon";

type BreadcrumbItem = {
	key: string;
	label: ReactNode;
	/** 上级的去处，传路由的 `<Link>`；不给时这一级只写名字。 */
	render?: ReactElement;
};

function BreadcrumbLink({
	render,
	children,
}: {
	render: ReactElement;
	children: ReactNode;
}) {
	return useRender({
		defaultTagName: "a",
		props: { children, className: "ui-breadcrumb-link" },
		render,
	});
}

/**
 * 页头里的面包屑，照 lobe-ui：14px，项与分隔之间 8px；上级可点着回去，末级是这一页的名字。
 * 两边和 NavHeaderTitle 一样留 8px，放进页头时字与别的页头标题对齐。
 */
export function Breadcrumb({ items }: { items: readonly BreadcrumbItem[] }) {
	return (
		<nav aria-label="页面路径" className="ui-breadcrumb">
			{items.map((item, index) => {
				const last = index === items.length - 1;
				return (
					<Fragment key={item.key}>
						{index > 0 && (
							<Icon
								aria-hidden
								className="ui-breadcrumb-separator"
								icon={ChevronRightIcon}
								size="small"
							/>
						)}
						{last ? (
							<span aria-current="page" className="ui-breadcrumb-page">
								{item.label}
							</span>
						) : item.render ? (
							<BreadcrumbLink render={item.render}>{item.label}</BreadcrumbLink>
						) : (
							<span className="ui-breadcrumb-ancestor">{item.label}</span>
						)}
					</Fragment>
				);
			})}
		</nav>
	);
}
