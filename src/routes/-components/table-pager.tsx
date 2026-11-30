import { createLink } from "@tanstack/react-router";
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import type { ComponentProps, ReactElement } from "react";
import { Button } from "#/components/ui/button";
import { integer } from "#/lib/format";
import type { TablePage } from "#/lib/paging";

type PageLinkState = { disabled: boolean; current?: true };

/** 保持分页控件和焦点；禁用时由路由链接去掉地址。 */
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

/**
 * 管理页一张表多于一页时的表脚：这一页是第几到第几行、一共多少，和翻页。只有一页时不用它：
 * 行都在眼前，不另写一遍总数。
 * `units.row` 数行、`units.total` 数总数：人的表写「第 1–50 个，共 320 人」。
 */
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

/** 当前页左右各留几页，再往外用省略号收起。 */
const SIBLINGS = 1;

type PageItem = number | "gap-start" | "gap-end";

/**
 * 列出哪些页码：首页和末页总在，当前页左右各 `SIBLINGS` 页，中间断开处放省略号，
 * 例如 `1 … 4 5 6 … 70`。页数少到放得下时全列。
 */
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

/** 上一页、下一页和已选页都保留同一个链接元素，等待取数时阻止重复导航。 */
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
