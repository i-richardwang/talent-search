import { type PersonDetail, placeOf } from "#/capabilities/search/result";
import { CareerBar } from "#/components/career-bar";
import { DetailSection } from "#/components/detail-drawer";
import { Dot } from "#/components/evidence-dot";
import {
	type NamedVerification,
	VerificationDetail,
} from "#/components/search-verification";
import { Block } from "#/components/ui/block";
import { Descriptions, DescriptionsItem } from "#/components/ui/descriptions";
import { Empty } from "#/components/ui/empty";
import { Tag } from "#/components/ui/tag";
import { Text } from "#/components/ui/text";
import { educationSpan } from "#/kernel/education";
import { ENGAGEMENTS } from "#/kernel/engagement";
import { EXPERIENCE_TYPE_NAMES } from "#/kernel/experience";
import { dots, duration, period } from "#/kernel/format";
import { orgLabel } from "#/kernel/org";
import type { CompanyMeta } from "#/platform/db/schema";

type Segment = PersonDetail["timeline"][number];

const NONE: ReadonlySet<number> = new Set();

/** 与教育经历及加载占位共用列宽，保证文字左对齐。 */
export const TIMELINE_RAIL = "grid grid-cols-[1rem_minmax(0,1fr)] gap-x-2";

export function PersonCareer({
	timeline,
	educations,
	hireDate,
	counted = NONE,
	verification,
}: {
	timeline: PersonDetail["timeline"];
	educations: PersonDetail["educations"];
	hireDate: string | null;
	counted?: ReadonlySet<number>;
	verification?: NamedVerification[];
}) {
	if (!timeline.length && !educations.length)
		return (
			<Empty
				description="人事同步或简历读好之后，经历会出现在这里。"
				title="还没有经历记录"
			/>
		);
	return (
		<div className="flex flex-col gap-6">
			{timeline.length > 0 && (
				<DetailSection title="任职经历">
					<div>
						<CareerBar counted={counted} hireDate={hireDate} rows={timeline} />
						<Timeline
							verification={verification}
							counted={counted}
							rows={timeline}
						/>
					</div>
				</DetailSection>
			)}
			{educations.length > 0 && (
				<DetailSection title="教育经历">
					<PersonEducations educations={educations} />
				</DetailSection>
			)}
		</div>
	);
}

export function Timeline({
	rows,
	counted,
	verification = [],
}: {
	rows: PersonDetail["timeline"];
	counted: ReadonlySet<number>;
	verification?: NamedVerification[];
}) {
	const details = Map.groupBy(verification, (c) => c.experienceId);
	const ordered = [...rows].reverse();
	// 仅在同时存在内部与外部经历时标注「外部」，外部候选人全为外部经历无需重复标注
	const mixed =
		rows.some((row) => row.kind === "external") &&
		rows.some((row) => row.kind !== "external");
	return (
		<ol>
			{ordered.map((row, i) => (
				<TimelineSegment
					hit={counted.has(row.id)}
					verification={details.get(row.id)}
					isLast={i === ordered.length - 1}
					key={row.id}
					markExternal={mixed}
					row={row}
				/>
			))}
		</ol>
	);
}

function TimelineSegment({
	row: x,
	hit,
	verification,
	isLast,
	markExternal,
}: {
	row: Segment;
	verification?: NamedVerification[];
	hit: boolean;
	isLast: boolean;
	markExternal: boolean;
}) {
	const external = x.kind === "external";
	const place = placeOf(x);
	const seq = external
		? dots(x.seqInferredL1, x.seqInferredL2)
		: dots(x.seqL1, x.seqL2, x.seqL3);

	return (
		/* 供 CareerBar 点击时滚动定位（career-bar.tsx） */
		<li className={TIMELINE_RAIL} id={`exp-${x.id}`}>
			<span className="flex flex-col items-center pt-2">
				<span className="flex h-(--text-base--line-height) items-center">
					<Dot className="size-2.5" found={hit} />
				</span>
				{!isLast && <span className="w-px flex-1 bg-border" />}
			</span>

			<div className={isLast ? "" : "pb-3"}>
				{/* 未命中段保留相同内边距，以与命中段文字对齐 */}
				<Block
					gap={2}
					paddingBlock={8}
					paddingInline={12}
					variant={hit ? "filled" : "borderless"}
				>
					<div className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-base">
						{place && <span className="font-medium">{place}</span>}
						<span className={place ? undefined : "font-medium"}>
							{x.title || "（无岗位）"}
						</span>
						{x.level && (
							<Text size="xs" type="secondary">
								{x.level}
							</Text>
						)}
						{x.experienceType !== "work" && (
							<Tag size="small">{EXPERIENCE_TYPE_NAMES[x.experienceType]}</Tag>
						)}
						{external && markExternal && <Tag size="small">外部</Tag>}
					</div>

					<div className="flex flex-wrap items-baseline gap-x-2 text-fg-secondary text-xs">
						<span className="tabular-nums">
							{dots(period(x.startDate, x.endDate), duration(x.months))}
						</span>
						{seq && <span>{external ? `${seq}（推断）` : seq}</span>}
						{external && (
							<CompanyLine industries={x.mainIndustries} meta={x.companyMeta} />
						)}
					</div>
					{x.departmentPath && (
						<Text size="xs" type="tertiary">
							{orgLabel(x.departmentPath)}
						</Text>
					)}

					<Skills skills={x.skills} />
					{verification?.map((c) => (
						<div key={c.conditionId} className="my-1.5">
							<VerificationDetail claim={c} />
						</div>
					))}

					{/* 经历判定基于整段语义而非字面匹配，因此不对原文做关键词高亮 */}
					{x.description && (
						<p className="read-cjk mt-1 text-fg-secondary text-base" lang="zh">
							{x.description}
						</p>
					)}
				</Block>
			</div>
		</li>
	);
}

function Skills({ skills }: { skills: Segment["skills"] }) {
	const groups = [...ENGAGEMENTS, null]
		.map((level) => ({
			level,
			items: skills.filter((one) => one.engagement === level),
		}))
		.filter(({ items }) => items.length > 0);
	if (!groups.length) return null;
	return (
		<Descriptions className="mt-1" size="small">
			{groups.map(({ level, items }) => (
				<DescriptionsItem key={level ?? "skill"} label={level ?? "技能"}>
					<span className="flex flex-wrap gap-1">
						{items.map((skill) => (
							<Tag key={skill.text} size="small">
								{skill.text}
							</Tag>
						))}
					</span>
				</DescriptionsItem>
			))}
		</Descriptions>
	);
}

function CompanyLine({
	meta,
	industries,
}: {
	meta: CompanyMeta | null;
	industries: string[];
}) {
	const line = dots(
		...[meta?.company_tag, industries.join("、"), meta?.nature].map((v) =>
			v === "未知" ? "" : v,
		),
	);
	if (!line) return null;
	return <span>{line}</span>;
}

/** 与目录教育视图的去重维度一致，保证同一人下唯一。 */
function educationKey(ed: PersonDetail["educations"][number]) {
	return [
		ed.school,
		ed.major,
		ed.educationLevel,
		ed.graduationYear,
		ed.startDate,
		ed.endDate,
	].join("|");
}

function PersonEducations({
	educations,
}: {
	educations: PersonDetail["educations"];
}) {
	return (
		<ul className="flex flex-col gap-1.5">
			{educations.map((ed) => {
				const span = educationSpan(
					ed.startDate?.slice(0, 7),
					ed.endDate?.slice(0, 7),
					ed.graduationYear,
				);
				return (
					<li className={TIMELINE_RAIL} key={educationKey(ed)}>
						<span />
						<div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 px-3 py-1">
							<div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5 text-sm">
								{ed.school && <span className="font-medium">{ed.school}</span>}
								{ed.educationLevel && <span>{ed.educationLevel}</span>}
								{ed.major && <Text type="secondary">{ed.major}</Text>}
								{ed.schoolTier && <Tag size="small">{ed.schoolTier}</Tag>}
								{ed.overseasEducated && <Tag size="small">海外学历</Tag>}
							</div>
							{span && (
								<Text
									className="shrink-0 tabular-nums"
									size="xs"
									type="secondary"
								>
									{span}
								</Text>
							)}
						</div>
					</li>
				);
			})}
		</ul>
	);
}
