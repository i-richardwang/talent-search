import { CareerBar } from "#/components/career-bar";
import { DetailSection } from "#/components/detail-drawer";
import { Dot } from "#/components/evidence-dot";
import { Block } from "#/components/ui/block";
import { Descriptions, DescriptionsItem } from "#/components/ui/descriptions";
import { Empty } from "#/components/ui/empty";
import { Tag } from "#/components/ui/tag";
import { Text } from "#/components/ui/text";
import type { CompanyMeta } from "#/db/schema";
import { educationSpan } from "#/lib/education";
import { ENGAGEMENTS } from "#/lib/engagement";
import { EXPERIENCE_TYPE_NAMES } from "#/lib/experience";
import { dots, duration, period } from "#/lib/format";
import { orgLabel } from "#/lib/org";
import { type PersonDetail, placeOf } from "#/search/result";

type Segment = PersonDetail["timeline"][number];

const NONE: ReadonlySet<number> = new Set();

/**
 * 时间线左边一列是节点，右边是内容；教育经历和等待时的占位行同一套列，字和任职经历的字对齐。
 */
export const TIMELINE_RAIL = "grid grid-cols-[1rem_minmax(0,1fr)] gap-x-2";

/**
 * 履历：任职经历（职业轨迹条和时间线）在上，教育经历在下。`counted` 是从搜索打开时算数的段，
 * 轨迹条和时间线上整段铺底；别的入口不传。
 */
export function PersonCareer({
	timeline,
	educations,
	hireDate,
	counted = NONE,
}: {
	timeline: PersonDetail["timeline"];
	educations: PersonDetail["educations"];
	hireDate: string | null;
	counted?: ReadonlySet<number>;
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
						<Timeline counted={counted} rows={timeline} />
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

/**
 * 任职经历时间线，最近的在最上面。算数的段整段铺一块底，节点是实心的证据点：
 * HR 直接在那一段上读岗位和原文核对，不另写它为哪条条件算数。
 */
export function Timeline({
	rows,
	counted,
}: {
	rows: PersonDetail["timeline"];
	counted: ReadonlySet<number>;
}) {
	const ordered = [...rows].reverse();
	// 只有员工的入职前经历才需要标出「外部」：外部候选人的每一段都是
	const mixed =
		rows.some((row) => row.kind === "external") &&
		rows.some((row) => row.kind !== "external");
	return (
		<ol>
			{ordered.map((row, i) => (
				<TimelineSegment
					hit={counted.has(row.id)}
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
	isLast,
	markExternal,
}: {
	row: Segment;
	hit: boolean;
	isLast: boolean;
	markExternal: boolean;
}) {
	const external = x.kind === "external";
	const place = placeOf(x);
	// 外部的段没有登记的序列，只有推断出的一对
	const seq = external
		? dots(x.seqInferredL1, x.seqInferredL2)
		: dots(x.seqL1, x.seqL2, x.seqL3);

	return (
		/* id 是职业轨迹条点击时的滚动目标（career-bar.tsx） */
		<li className={TIMELINE_RAIL} id={`exp-${x.id}`}>
			{/* 顶上让出段内的上边距，节点和第一行字对齐 */}
			<span className="flex flex-col items-center pt-2">
				<span className="flex h-(--text-base--line-height) items-center">
					<Dot className="size-2.5" found={hit} />
				</span>
				{!isLast && <span className="w-px flex-1 bg-border" />}
			</span>

			<div className={isLast ? "" : "pb-3"}>
				{/* 不算数的段同样留边距，各段的字对齐 */}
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

					{/* 算不算是读过整段之后的结论，原话里未必有哪几个字，因此原文不做字面高亮。 */}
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

/** 读出的技能按投入档由深到浅一档一行；没有投入档的写在「技能」一行。 */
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

/** 外部那家公司是什么：人事登记的公司档和企业性质，中间是它的主营行业。 */
function CompanyLine({
	meta,
	industries,
}: {
	meta: CompanyMeta | null;
	industries: string[];
}) {
	// 「未知」是源里的占位串，和空值一样不占一格
	const line = dots(
		...[meta?.company_tag, industries.join("、"), meta?.nature].map((v) =>
			v === "未知" ? "" : v,
		),
	);
	if (!line) return null;
	return <span>{line}</span>;
}

/** 一段教育的键：目录的教育视图按这几项把同一段合成一行，一个人身上这几项不会重复。 */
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
