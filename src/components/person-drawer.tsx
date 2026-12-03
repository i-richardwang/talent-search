import { ChevronDownIcon, ChevronUpIcon } from "lucide-react";
import { type ReactNode, useEffect, useEffectEvent } from "react";
import { DetailDrawer } from "#/components/detail-drawer";
import { PersonActions } from "#/components/person-actions";
import { PersonCareer } from "#/components/person-career";
import { PersonSections } from "#/components/person-sections";
import { PersonIdentity, PersonSummary } from "#/components/person-summary";
import { ActionIcon } from "#/components/ui/action-icon";
import type {
	EducationEntry,
	InterviewEntry,
	PersonOwnerSummary,
} from "#/search/result";
import type { PersonProfile, SegmentView } from "#/server/data";
import type { TouchEntry } from "#/server/person-touches";
import type { ResumeSource } from "#/server/resume-files";
import type { PersonListData } from "#/server/sourcing-lists";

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

/** 人员档案抽屉供数据页、人才池与寻访清单共用，由列表路由决定关闭后的地址。 */
export function PersonDrawer({
	close,
	title,
	extra,
	description,
	children,
}: {
	close: () => void;
	title: ReactNode;
	extra?: ReactNode;
	description?: ReactNode;
	children: ReactNode;
}) {
	return (
		<DetailDrawer
			/* 表里的段落带着组织路径，详情档一行放不下几个字，给到宽的那一档 */
			width="var(--container-detail-wide)"
			close={close}
			description={description}
			extra={extra}
			title={title}
		>
			{children}
		</DetailDrawer>
	);
}

/** 一个人的档案和他名下的每一段：登记的字段和解析出的结果并排。 */
export function PersonRecord({
	lists,
	currentListId,
	person,
	owner,
	educations = [],
	interviews = [],
	sources = [],
	touches = [],
	segments,
	navigation,
	close,
}: {
	person: PersonProfile;
	owner?: PersonOwnerSummary;
	educations?: readonly EducationEntry[];
	interviews?: readonly InterviewEntry[];
	currentListId?: string;
	lists?: PersonListData;
	touches?: TouchEntry[];
	sources?: ResumeSource[];
	segments: SegmentView[];
	navigation?: DrawerNavigation;
	close: () => void;
}) {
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
			description={
				<PersonSummary
					lists={lists}
					owner={owner}
					person={person}
					sources={sources}
				/>
			}
			extra={
				<div className="flex items-center gap-1.5">
					{hasNavigation && (
						<div className="me-1 flex items-center gap-0.5 border-border-secondary border-e pe-2">
							<ActionIcon
								disabled={!prev}
								icon={ChevronUpIcon}
								onClick={prev}
								size="small"
								title="上一位"
								tooltipProps={{ hotkey: "up", placement: "bottom" }}
							/>
							<ActionIcon
								disabled={!next}
								icon={ChevronDownIcon}
								onClick={next}
								size="small"
								title="下一位"
								tooltipProps={{ hotkey: "down", placement: "bottom" }}
							/>
						</div>
					)}
					<PersonActions
						linkToProfile
						owner={owner}
						person={person}
						sources={sources}
					/>
				</div>
			}
			title={<PersonIdentity person={person} />}
		>
			<PersonSections
				key={person.personId}
				owner={owner}
				person={person}
				interviews={interviews}
				touches={touches}
				sources={sources}
				lists={lists}
				currentListId={currentListId}
				onRemoveCurrent={close}
				career={
					<PersonCareer
						educations={educations}
						hireDate={person.hireDate}
						segments={segments}
					/>
				}
			/>
		</PersonDrawer>
	);
}
