import type { ReactNode } from "react";
import {
	DETAIL_LABEL_WIDTH,
	DetailDrawer,
	DetailSection,
} from "#/components/detail-drawer";
import { ExternalProfile } from "#/components/external-profile";
import { PersonLists } from "#/components/person-lists";
import { PersonSections } from "#/components/person-sections";
import { ResumeSources } from "#/components/resume-sources";
import { StatusBadge } from "#/components/status-badge";
import { Block } from "#/components/ui/block";
import { CopyButton } from "#/components/ui/copy-button";
import { Descriptions, DescriptionsItem } from "#/components/ui/descriptions";
import { Empty } from "#/components/ui/empty";
import { ENGAGEMENTS } from "#/lib/engagement";
import { dots, duration, integer, period } from "#/lib/format";
import { overseasValue } from "#/search/dimensions";
import type { PersonProfile, SegmentView } from "#/server/data";
import type { TouchEntry } from "#/server/person-touches";
import type { ResumeSource } from "#/server/resume-files";
import type { PersonListData } from "#/server/sourcing-lists";

/** 人员档案抽屉供数据页和人才池共用，由列表路由决定关闭后的地址。 */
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
	const sequence = [person.curSeqL1, person.curSeqL2, person.curSeqL3]
		.filter(Boolean)
		.join(" · ");
	const profile: [label: string, value: string | null][] = [
		["部门", person.curDept],
		["岗位", person.curTitle],
		["职级", person.curLevel],
		["序列", sequence || null],
		["入职时间", person.hireDate],
		["招聘渠道", person.recruitment],
		["学历", person.educationLevel],
		["学校", person.school],
		["学校档", person.schoolTier],
		["海外学历", overseasValue(person.overseasEducated)],
	];
	return (
		<PersonDrawer
			close={close}
			description={
				<Descriptions labelWidth={DETAIL_LABEL_WIDTH}>
					{person.talentType === "外部候选人" ? (
						<ExternalProfile person={person} />
					) : (
						profile.map(([label, value]) =>
							value ? (
								<DescriptionsItem key={label} label={label}>
									{value}
								</DescriptionsItem>
							) : null,
						)
					)}
				</Descriptions>
			}
			extra={
				person.empId && <CopyButton content={person.empId} title="复制工号" />
			}
			title={
				<>
					{person.name}
					<span className="ms-2 font-normal text-fg-secondary text-base tabular-nums">
						{person.empId ?? person.talentType}
					</span>
				</>
			}
		>
			<PersonSections
				hasSources={sources.length > 0}
				key={person.personId}
				person={person}
				touches={touches}
				files={
					<>
						<PersonLists
							variant="drawer"
							currentListId={currentListId}
							onRemoveCurrent={close}
							data={lists}
							person={person.personId}
						/>
						<ResumeSources
							items={sources}
							personId={person.personId}
							variant="drawer"
						/>
					</>
				}
				career={
					segments.length === 0 ? (
						<Empty
							description="名下还没有经历记录，请联系管理员。"
							title="还没有经历记录"
						/>
					) : (
						KINDS.map(([kind, label]) => {
							const part = segments.filter((one) => one.kind === kind);
							return part.length === 0 ? null : (
								<DetailSection
									count={`${integer(part.length)} 段`}
									key={kind}
									title={label}
								>
									<div className="flex flex-col gap-2">
										{part.map((segment) => (
											<Segment key={segment.id} segment={segment} />
										))}
									</div>
								</DetailSection>
							);
						})
					)
				}
			/>
		</PersonDrawer>
	);
}

/**
 * 两组的先后与名字，名字与证据行共用同一套说法。分界读 `kind`，不从入职日推：
 * 内部经历的开始日可能早于入职日（并购、转正）。
 */
const KINDS = [
	["external", "外部"],
	["internal", "公司内"],
] as const;

/** 技能按投入档归组，从深到浅；没判断出档的排在最后，也照样显示。 */
function skillGroups(skills: SegmentView["skills"]) {
	const levels = [...ENGAGEMENTS, null].filter((level) =>
		skills.some((one) => one.engagement === level),
	);
	return (
		<Descriptions size="small">
			{levels.map((level) => (
				<DescriptionsItem key={level ?? ""} label={level}>
					{skills
						.filter((one) => one.engagement === level)
						.map((one) => one.text)
						.join("、")}
				</DescriptionsItem>
			))}
		</Descriptions>
	);
}

function Segment({ segment: s }: { segment: SegmentView }) {
	const registered = [s.seqL1, s.seqL2, s.seqL3].filter(Boolean).join(" · ");
	const inferred = [s.seqInferredL1, s.seqInferredL2]
		.filter(Boolean)
		.join(" · ");
	return (
		<Block className="text-base" gap={12} padding={16} variant="outlined">
			<div className="flex items-start justify-between gap-2">
				<div className="flex flex-col gap-0.5">
					<p className="font-medium">
						{s.title || "（无岗位）"}
						<span className="ms-2 font-normal text-fg-secondary">
							{s.company || s.departmentPath || s.department}
						</span>
					</p>
					<p className="text-fg-secondary text-xs tabular-nums">
						{dots(period(s.startDate, s.endDate), duration(s.months), s.level)}
					</p>
				</div>
				{!s.derived ? (
					<StatusBadge tone="pending">待处理</StatusBadge>
				) : (
					s.unanswered && (
						<StatusBadge tone="interrupted">未能完整解析</StatusBadge>
					)
				)}
			</div>
			{(registered || inferred || s.skills.length > 0 || s.description) && (
				<Descriptions size="small">
					{(registered || inferred) && (
						<DescriptionsItem label="序列">
							{registered || (
								<>
									{inferred}
									<span className="text-fg-secondary">（推断）</span>
								</>
							)}
						</DescriptionsItem>
					)}
					{s.skills.length > 0 && (
						<DescriptionsItem label="技能">
							{skillGroups(s.skills)}
						</DescriptionsItem>
					)}
					{s.description && (
						/* 这一栏里唯一成段读的文字 */
						<DescriptionsItem label="描述">
							<span className="read-cjk block">{s.description}</span>
						</DescriptionsItem>
					)}
				</Descriptions>
			)}
		</Block>
	);
}
