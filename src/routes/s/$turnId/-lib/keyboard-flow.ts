import { useNavigate } from "@tanstack/react-router";
import { createContext, useEffect } from "react";
import { isEditableTarget, matchesHotkey } from "#/components/ui/hotkey";
import type { SearchResult } from "#/kernel/search/result";
import type { View } from "./view-params";

const CHOICE_KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9"];

/** 详情页眉的「上一位 / 下一位」：和 ↑↓ 走的是同一份名单、同一种换人方式。 */
export const SiblingContext = createContext<
	{ prev?: () => void; next?: () => void } | undefined
>(undefined);

type Navigate = ReturnType<typeof useNavigate>;

/** 换到名单里的另一个人。用 replace，浏览器后退键仍回到上一轮搜索。 */
export function showPerson(
	navigate: Navigate,
	at: { turnId: string; view: View },
	personId: string,
) {
	void navigate({
		to: "/s/$turnId/p/$personId",
		params: { turnId: at.turnId, personId },
		search: at.view,
		replace: true,
	});
	document
		.querySelector(`[data-person-id="${CSS.escape(personId)}"]`)
		?.scrollIntoView({ block: "nearest" });
}

export function useKeyboardFlow({
	onChoose,
	onEditQuery,
	onCloseDetail,
	results,
	personId,
	turnId,
	view,
	onPick,
	picked,
	onClearPicks,
	onHelp,
}: {
	onChoose?: (n: number) => void;
	onEditQuery: () => void;
	onCloseDetail: () => void;
	results: SearchResult[];
	personId: string | undefined;
	turnId: string;
	view: View;
	/** 不能选人时不传，空格与 Esc 不再处理选择。 */
	onPick?: (personId: string) => void;
	picked: number;
	onClearPicks?: () => void;
	onHelp: () => void;
}) {
	const navigate = useNavigate();

	useEffect(() => {
		const onKey = (e: KeyboardEvent) => {
			const el = document.activeElement;
			const busy =
				isEditableTarget(el) ||
				(el instanceof HTMLElement &&
					el.closest('[role="listbox"],[role="dialog"],[role="menu"]') !==
						null);
			const control =
				el instanceof HTMLElement &&
				el.closest(
					'button,a[href],[role="button"],[role="checkbox"],[role="radio"],[role="switch"],[role="combobox"],[role="slider"],[role="tab"],[role="spinbutton"],[role="textbox"]',
				) !== null;
			// 焦点在详情面板内时保留 ↑↓ 滚动，不触发切换人员
			const reading =
				el instanceof HTMLElement && el.closest("[data-pane=detail]") !== null;

			if (matchesHotkey(e, "/") && !busy && !control) {
				e.preventDefault();
				onEditQuery();
				return;
			}
			if (matchesHotkey(e, "?") && !busy && !control) {
				e.preventDefault();
				onHelp();
				return;
			}
			const digit = CHOICE_KEYS.find((key) => matchesHotkey(e, key));
			if (onChoose && digit && !busy && !control) {
				if (e.repeat) return;
				e.preventDefault();
				onChoose(Number(digit));
				return;
			}
			if (matchesHotkey(e, "esc")) {
				if (busy) return;
				if (personId) {
					e.preventDefault();
					onCloseDetail();
					return;
				}
				if (onClearPicks && picked > 0) {
					e.preventDefault();
					onClearPicks();
					return;
				}
			}
			if (busy || control || reading || results.length === 0) return;

			// 禁用长按连发：避免导航滞后读到旧 personId，或按住空格反复切换选中
			if (e.repeat) return;

			const at = results.findIndex((r) => r.person.personId === personId);

			if (onPick && matchesHotkey(e, "space") && at >= 0) {
				e.preventDefault();
				const one = results[at]?.person.personId;
				if (one) onPick(one);
				return;
			}

			const step =
				matchesHotkey(e, "down") || matchesHotkey(e, "j")
					? 1
					: matchesHotkey(e, "up") || matchesHotkey(e, "k")
						? -1
						: 0;
			if (step === 0) return;
			e.preventDefault();

			const next =
				at < 0
					? step > 0
						? 0
						: results.length - 1
					: Math.min(Math.max(at + step, 0), results.length - 1);
			const target = results[next]?.person.personId;
			if (!target || target === personId) return;

			showPerson(navigate, { turnId, view }, target);
		};

		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [
		onChoose,
		onEditQuery,
		onCloseDetail,
		onPick,
		picked,
		onClearPicks,
		onHelp,
		results,
		personId,
		turnId,
		view,
		navigate,
	]);
}
