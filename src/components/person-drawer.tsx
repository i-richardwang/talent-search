import { Link } from "@tanstack/react-router";
import { ChevronDownIcon, ChevronUpIcon, Maximize2Icon } from "lucide-react";
import { useEffect, useEffectEvent } from "react";
import { DETAIL_OVERLAY, DetailDrawer } from "#/components/detail-drawer";
import { PersonActions } from "#/components/person-actions";
import {
	type PersonData,
	PersonDetail,
	type PersonScene,
} from "#/components/person-detail";
import { PersonTitle } from "#/components/person-summary";
import { ActionIcon } from "#/components/ui/action-icon";
import { isEditableTarget, matchesHotkey } from "#/components/ui/hotkey";

type DrawerNavigation = {
	prev?: () => void;
	next?: () => void;
};

export function siblingNavigation(
	rows: readonly { personId: string }[],
	currentId: string,
	jump: (personId: string) => void,
): DrawerNavigation | undefined {
	const index = rows.findIndex((row) => row.personId === currentId);
	const prevId = index > 0 ? rows[index - 1]?.personId : undefined;
	const nextId =
		index >= 0 && index < rows.length - 1
			? rows[index + 1]?.personId
			: undefined;
	if (!prevId && !nextId) return undefined;
	return {
		prev: prevId ? () => jump(prevId) : undefined,
		next: nextId ? () => jump(nextId) : undefined,
	};
}

const ARROW_CONTROL =
	'[role="radio"],[role="radiogroup"],[role="combobox"],[role="slider"],[role="tab"],[role="tablist"],[role="spinbutton"],[role="textbox"],[aria-haspopup="menu"],[aria-haspopup="listbox"]';

export function PersonRecord({
	data,
	today,
	scene,
	navigation,
	close,
}: {
	data: PersonData;
	today: string;
	scene?: PersonScene;
	navigation?: DrawerNavigation;
	close: () => void;
}) {
	const { person } = data;
	const prev = navigation?.prev;
	const next = navigation?.next;
	const hasNavigation = Boolean(prev || next);
	const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
		if (event.repeat) return;
		const active = document.activeElement;
		if (isEditableTarget(event.target) || isEditableTarget(active)) return;
		if (document.querySelector(DETAIL_OVERLAY)) return;
		const arrowControl = (node: EventTarget | Element | null) =>
			node instanceof Element && node.closest(ARROW_CONTROL) !== null;
		if (arrowControl(event.target) || arrowControl(active)) return;
		const jump = matchesHotkey(event, "up")
			? prev
			: matchesHotkey(event, "down")
				? next
				: undefined;
		if (!jump) return;
		event.preventDefault();
		jump();
	});

	useEffect(() => {
		if (!hasNavigation) return;
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [hasNavigation]);

	return (
		<DetailDrawer
			close={close}
			extra={
				<>
					<PersonActions
						key={person.personId}
						owner={data.owner}
						person={person}
					/>
					{hasNavigation && (
						<>
							<ActionIcon
								className="max-sm:hidden"
								disabled={!prev}
								icon={ChevronUpIcon}
								onClick={prev}
								size="header"
								title="上一位"
								tooltipProps={{ hotkey: "up", placement: "bottom" }}
							/>
							<ActionIcon
								className="max-sm:hidden"
								disabled={!next}
								icon={ChevronDownIcon}
								onClick={next}
								size="header"
								title="下一位"
								tooltipProps={{ hotkey: "down", placement: "bottom" }}
							/>
						</>
					)}
					<ActionIcon
						className="max-sm:hidden"
						icon={Maximize2Icon}
						render={
							<Link params={{ personId: person.personId }} to="/p/$personId" />
						}
						size="header"
						title="展开到完整档案"
					/>
				</>
			}
			title={<PersonTitle person={person} />}
		>
			<PersonDetail
				data={data}
				key={person.personId}
				scene={scene}
				today={today}
			/>
		</DetailDrawer>
	);
}
