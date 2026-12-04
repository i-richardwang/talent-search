import { useRender } from "@base-ui/react/use-render";
import { ChevronRightIcon } from "lucide-react";
import { Fragment, type ReactElement, type ReactNode } from "react";
import { Icon } from "#/components/ui/icon";

type BreadcrumbItem = {
	key: string;
	label: ReactNode;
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
