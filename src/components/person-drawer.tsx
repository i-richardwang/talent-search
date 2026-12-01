import type { ReactNode } from "react";
import { DetailDrawer } from "#/components/detail-drawer";
import { PersonActions } from "#/components/person-actions";
import { PersonCareer } from "#/components/person-career";
import { PersonSections } from "#/components/person-sections";
import { PersonIdentity, PersonSummary } from "#/components/person-summary";
import type { PersonProfile, SegmentView } from "#/server/data";
import type { TouchEntry } from "#/server/person-touches";
import type { ResumeSource } from "#/server/resume-files";
import type { PersonListData } from "#/server/sourcing-lists";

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
	sources = [],
	touches = [],
	segments,
	close,
}: {
	person: PersonProfile;
	currentListId?: string;
	lists?: PersonListData;
	touches?: TouchEntry[];
	sources?: ResumeSource[];
	segments: SegmentView[];
	close: () => void;
}) {
	return (
		<PersonDrawer
			close={close}
			description={
				<PersonSummary person={person} sources={sources} lists={lists} />
			}
			extra={<PersonActions person={person} sources={sources} linkToProfile />}
			title={<PersonIdentity person={person} />}
		>
			<PersonSections
				key={person.personId}
				person={person}
				touches={touches}
				sources={sources}
				lists={lists}
				currentListId={currentListId}
				onRemoveCurrent={close}
				career={<PersonCareer hireDate={person.hireDate} segments={segments} />}
			/>
		</PersonDrawer>
	);
}
