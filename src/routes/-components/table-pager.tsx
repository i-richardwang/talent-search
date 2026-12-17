import { createLink } from "@tanstack/react-router";
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import type { ComponentProps, ReactElement } from "react";
import { Button } from "#/components/ui/button";
import { integer } from "#/kernel/format";
import type { TablePage } from "#/kernel/paging";

type PageLinkState = { disabled: boolean; current?: true };

/** 禁用时保留锚点与键盘焦点，由路由链接移除 href。 */
export const TablePageLink = createLink(function TablePageAnchor({
	current,
	disabled,
	...props
}: ComponentProps<"a"> & { disabled?: boolean; current?: true }) {
	return (
		<a
			{...props}
			aria-current={current ? "page" : undefined}
			aria-disabled={(!current && disabled) || undefined}
			role={current ? undefined : props.role}
			tabIndex={0}
		/>
	);
});

type PageLink = (page: number, state: PageLinkState) => ReactElement;

export function TablePager({
	table,
	units,
	linkTo,
	pending = false,
}: {
	table: TablePage<unknown>;
	units: { row: string; total: string };
	linkTo: PageLink;
	pending?: boolean;
}) {
	const { from, page, pages, rows, total } = table;
	return (
		<div className="flex items-center justify-between gap-3">
			<p className="whitespace-nowrap text-fg-secondary text-sm tabular-nums">
				第 {integer(from)}–{integer(from + rows.length - 1)} {units.row}，共{" "}
				{integer(total)} {units.total}
			</p>
			<PageNav linkTo={linkTo} page={page} pages={pages} pending={pending} />
		</div>
	);
}

const SIBLINGS = 1;

type PageItem = number | "gap-start" | "gap-end";

function pageItems(page: number, pages: number): PageItem[] {
	if (pages <= SIBLINGS * 2 + 5)
		return Array.from({ length: pages }, (_, index) => index + 1);
	const start = Math.max(2, page - SIBLINGS);
	const end = Math.min(pages - 1, page + SIBLINGS);
	const items: PageItem[] = [1];
	if (start > 2) items.push("gap-start");
	for (let at = start; at <= end; at += 1) items.push(at);
	if (end < pages - 1) items.push("gap-end");
	items.push(pages);
	return items;
}

function PageNav({
	page,
	pages,
	linkTo,
	pending,
}: {
	page: number;
	pages: number;
	linkTo: PageLink;
	pending: boolean;
}) {
	const step = (to: number, label: string, icon: typeof ChevronLeftIcon) => {
		const beyond = to < 1 || to > pages;
		return (
			<Button
				aria-label={label}
				icon={icon}
				render={linkTo(beyond ? page : to, { disabled: pending || beyond })}
				size="small"
				type="text"
			/>
		);
	};
	return (
		<nav aria-label="翻页" className="flex items-center gap-1">
			{step(page - 1, "上一页", ChevronLeftIcon)}
			{pageItems(page, pages).map((item) =>
				typeof item === "number" ? (
					<Button
						key={item}
						render={linkTo(item, {
							disabled: pending || item === page,
							current: item === page ? true : undefined,
						})}
						size="small"
						type={item === page ? "fill" : "text"}
					>
						<span className="tabular-nums">{item}</span>
					</Button>
				) : (
					<span
						aria-hidden="true"
						className="min-w-6 text-center text-fg-quaternary"
						key={item}
					>
						…
					</span>
				),
			)}
			{step(page + 1, "下一页", ChevronRightIcon)}
		</nav>
	);
}
