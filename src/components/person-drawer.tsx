import { Link } from "@tanstack/react-router";
import { ChevronDownIcon, ChevronUpIcon, Maximize2Icon } from "lucide-react";
import { type ReactNode, useEffect, useEffectEvent } from "react";
import { DetailDrawer } from "#/components/detail-drawer";
import { PersonActions } from "#/components/person-actions";
import {
	type PersonData,
	PersonDetail,
	type PersonScene,
} from "#/components/person-detail";
import { PersonTitle } from "#/components/person-summary";
import { ActionIcon } from "#/components/ui/action-icon";

type DrawerNavigation = {
	prev?: () => void;
	next?: () => void;
};

/** 按当前列表页顺序构造抽屉的上一位 / 下一位跳转回调。 */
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

function isEditable(target: EventTarget | null): boolean {
	if (!(target instanceof HTMLElement)) return false;
	const tag = target.tagName;
	return (
		tag === "INPUT" ||
		tag === "TEXTAREA" ||
		tag === "SELECT" ||
		target.isContentEditable
	);
}

/** 人员详情的抽屉外壳：人才池、清单、我的跟进和人员总库共用，关掉之后回到哪由列表路由决定。 */
export function PersonDrawer({
	close,
	title,
	extra,
	children,
}: {
	close: () => void;
	title: ReactNode;
	extra?: ReactNode;
	children: ReactNode;
}) {
	return (
		<DetailDrawer
			/* 任职经历带着组织路径，详情档一行放不下几个字，给到宽的那一档 */
			width="var(--container-detail-wide)"
			close={close}
			extra={extra}
			title={title}
		>
			{children}
		</DetailDrawer>
	);
}

/**
 * 抽屉里的一个人：页头是名字和编号，右边登记联系、加入清单、上一位下一位（键盘 ↑↓）、
 * 展开到完整档案和关闭；正文是 `PersonDetail`。
 */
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
		if (
			event.defaultPrevented ||
			event.altKey ||
			event.ctrlKey ||
			event.metaKey ||
			event.shiftKey ||
			isEditable(event.target)
		)
			return;
		if (event.key === "ArrowUp" && prev) {
			event.preventDefault();
			prev();
		} else if (event.key === "ArrowDown" && next) {
			event.preventDefault();
			next();
		}
	});

	useEffect(() => {
		if (!hasNavigation) return;
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [hasNavigation]);

	return (
		<PersonDrawer
			close={close}
			extra={
				<>
					<PersonActions owner={data.owner} person={person} />
					{/* 抽屉在窄屏上铺满，切换和展开都用不上 */}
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
		</PersonDrawer>
	);
}
