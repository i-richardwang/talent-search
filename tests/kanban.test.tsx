/**
 * 看板上一张卡换了列：卡是新列里的新元素，原来拿着焦点的按钮没了。焦点跟着卡过去，落在
 * 原来那一格（`extra` 里的按钮或卡片链接），不掉回页顶；焦点不在这张卡上时不抢焦点。
 */
import "./dom";
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import type { Root } from "react-dom/client";

const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { KanbanBoard, KanbanCard, KanbanCardLink } = await import(
	"#/components/ui/kanban"
);

type Card = { id: string; column: string };

let host: HTMLElement;
let root: Root;

beforeEach(() => {
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
});

afterEach(() => {
	act(() => root.unmount());
	host.remove();
});

function render(cards: Card[]) {
	act(() =>
		root.render(
			<>
				<button type="button">看板外</button>
				<KanbanBoard
					columns={["甲", "乙"].map((key) => ({
						droppable: true,
						emptyText: "没有人",
						items: cards.filter((card) => card.column === key),
						key,
						label: key,
					}))}
					getItemId={(card) => card.id}
					onMoveItem={() => undefined}
					renderCard={(card) => (
						<KanbanCard
							extra={
								<button aria-label={`更多操作 · ${card.id}`} type="button">
									…
								</button>
							}
						>
							<KanbanCardLink href={`#${card.id}`}>{card.id}</KanbanCardLink>
						</KanbanCard>
					)}
				/>
			</>,
		),
	);
}

const find = (selector: string) => {
	const el = host.querySelector<HTMLElement>(selector);
	assert.ok(el, selector);
	return el;
};
const columnOf = (el: Element | null) =>
	el?.closest<HTMLElement>("[data-kanban-column]")?.dataset.kanbanColumn;

test("从「…」换列后焦点跟到新列里的同一个按钮", () => {
	render([
		{ column: "甲", id: "a" },
		{ column: "甲", id: "b" },
	]);
	act(() => find('[aria-label="更多操作 · a"]').focus());
	render([
		{ column: "乙", id: "a" },
		{ column: "甲", id: "b" },
	]);
	assert.equal(
		document.activeElement?.getAttribute("aria-label"),
		"更多操作 · a",
	);
	assert.equal(columnOf(document.activeElement), "乙");
});

test("焦点在卡片链接上时回到链接", () => {
	render([{ column: "甲", id: "a" }]);
	act(() => find('a[href="#a"]').focus());
	render([{ column: "乙", id: "a" }]);
	assert.equal(document.activeElement?.getAttribute("href"), "#a");
	assert.equal(columnOf(document.activeElement), "乙");
});

test("焦点在别处时换列不抢焦点", () => {
	render([
		{ column: "甲", id: "a" },
		{ column: "甲", id: "b" },
	]);
	act(() => find('[aria-label="更多操作 · a"]').focus());
	act(() => find("button:not([aria-label])").focus());
	render([
		{ column: "乙", id: "a" },
		{ column: "甲", id: "b" },
	]);
	assert.equal(document.activeElement?.textContent, "看板外");
});
