import { useNavigate } from "@tanstack/react-router";
import { useEffect } from "react";
import type { SearchResult } from "#/capabilities/search/result";
import type { View } from "./view-params";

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
			if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
			// 跳过输入法组字阶段的按键
			if (e.isComposing || e.key === "Process") return;
			const el = document.activeElement;
			const busy =
				el instanceof HTMLElement &&
				(el.tagName === "INPUT" ||
					el.tagName === "TEXTAREA" ||
					el.tagName === "SELECT" ||
					el.isContentEditable ||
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

			if (e.key === "/" && !busy && !control) {
				e.preventDefault();
				onEditQuery();
				return;
			}
			if (e.key === "?" && !busy && !control) {
				e.preventDefault();
				onHelp();
				return;
			}
			if (onChoose && /^[1-9]$/.test(e.key) && !busy && !control) {
				if (e.repeat) return;
				e.preventDefault();
				onChoose(Number(e.key));
				return;
			}
			if (e.key === "Escape") {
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

			if (onPick && e.key === " " && at >= 0) {
				e.preventDefault();
				const one = results[at]?.person.personId;
				if (one) onPick(one);
				return;
			}

			const step =
				e.key === "ArrowDown" || e.key === "j"
					? 1
					: e.key === "ArrowUp" || e.key === "k"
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

			// 使用 replace 切换详情，保持浏览器后退键返回上一轮搜索
			navigate({
				to: "/s/$turnId/p/$personId",
				params: { turnId, personId: target },
				search: view,
				replace: true,
			});
			document
				.querySelector(`[data-person-id="${CSS.escape(target)}"]`)
				?.scrollIntoView({ block: "nearest" });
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
