import { GraduationCapIcon } from "lucide-react";
import { CareerBar } from "#/components/career-bar";
import { StatusBadge } from "#/components/status-badge";
import { Empty } from "#/components/ui/empty";
import { Icon } from "#/components/ui/icon";
import { Tag } from "#/components/ui/tag";
import { Text } from "#/components/ui/text";
import { ENGAGEMENTS } from "#/lib/engagement";
import { EXPERIENCE_TYPE_NAMES } from "#/lib/experience";
import { dots, duration, period } from "#/lib/format";
import { type EducationEntry, placeOf } from "#/search/result";
import type { SegmentView } from "#/server/data";

const EMPTY_COUNTED: ReadonlySet<number> = new Set();

function educationSpan(ed: EducationEntry): string {
	if (ed.startDate && ed.endDate)
		return `${ed.startDate.slice(0, 7)} – ${ed.endDate.slice(0, 7)}`;
	if (ed.startDate && ed.graduationYear)
		return `${ed.startDate.slice(0, 7)} – ${ed.graduationYear} 届`;
	if (ed.startDate) return `${ed.startDate.slice(0, 7)} 入学`;
	if (ed.endDate) return `${ed.endDate.slice(0, 7)} 毕业`;
	if (ed.graduationYear) return `${ed.graduationYear} 届`;
	return "";
}

/** 教育经历列表（多段或含专业/届别时展示），供档案页、抽屉和搜索右栏共用。 */
export function PersonEducations({
	educations,
}: {
	educations: readonly EducationEntry[];
}) {
	if (!educations.length) return null;
	return (
		<section
			aria-label="教育经历"
			className="flex flex-col gap-2 border-border-secondary border-t pt-4"
		>
			<h3 className="flex items-center gap-2 px-2 py-1">
				<Icon className="text-fg-tertiary" icon={GraduationCapIcon} size={16} />
				<Text size="sm" type="secondary" weight="medium">
					教育经历
				</Text>
			</h3>
			<ul className="flex flex-col gap-1.5 px-3">
				{educations.map((ed) => {
					const span = educationSpan(ed);
					return (
						<li
							className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 py-1"
							key={ed.id}
						>
							<div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5 text-sm">
								{ed.school && (
									<span className="font-medium text-fg">{ed.school}</span>
								)}
								{ed.educationLevel && (
									<span className="text-fg">{ed.educationLevel}</span>
								)}
								{ed.major && (
									<span className="text-fg-secondary">{ed.major}</span>
								)}
								{ed.schoolTier && (
									<Tag size="small" variant="filled">
										{ed.schoolTier}
									</Tag>
								)}
								{ed.overseasEducated && (
									<Tag size="small" variant="filled">
										海外
									</Tag>
								)}
							</div>
							{span && (
								<span className="shrink-0 text-fg-secondary text-xs tabular-nums">
									{span}
								</span>
							)}
						</li>
					);
				})}
			</ul>
		</section>
	);
}

/**
 * 统一的履历时间轴（供抽屉与独立档案页共用），与搜索右栏共享同一套生涯轨迹条与无框时间轴语言，
 * 额外呈现每段解析出的技能胶囊与解析状态。
 */
export function PersonCareer({
	segments,
	educations = [],
	hireDate = null,
}: {
	segments: SegmentView[];
	educations?: readonly EducationEntry[];
	hireDate?: string | null;
}) {
	if (!segments.length && !educations.length)
		return (
			<Empty
				description="名下还没有经历记录，请联系管理员。"
				title="还没有经历记录"
			/>
		);
	const ordered = [...segments].reverse();
	return (
		<div className="flex flex-col gap-4">
			{segments.length > 0 && (
				<div className="flex flex-col">
					<CareerBar
						counted={EMPTY_COUNTED}
						hireDate={hireDate}
						rows={segments}
					/>
					<ol>
						{ordered.map((segment, index) => (
							<CareerSegment
								isLast={index === ordered.length - 1}
								key={segment.id}
								segment={segment}
							/>
						))}
					</ol>
				</div>
			)}
			<PersonEducations educations={educations} />
		</div>
	);
}

/** 技能按投入档由深到浅排列成胶囊。 */
function SkillPills({ skills }: { skills: SegmentView["skills"] }) {
	const groups = [...ENGAGEMENTS, null]
		.map((level) => ({
			level,
			items: skills.filter((one) => one.engagement === level),
		}))
		.filter(({ items }) => items.length > 0);
	if (!groups.length) return null;
	return (
		<div className="mt-2 flex flex-col gap-1.5">
			{groups.map(({ level, items }) => (
				<div
					className="flex flex-wrap items-center gap-1.5"
					key={level ?? "ungraded"}
				>
					{level && (
						<span className="shrink-0 text-fg-tertiary text-xs">{level}</span>
					)}
					{items.map((skill) => (
						<Tag
							className={
								level === "主导" ? "bg-fill-secondary text-fg" : undefined
							}
							key={`${level ?? ""}:${skill.text}`}
							size="small"
							variant="filled"
						>
							{skill.text}
						</Tag>
					))}
				</div>
			))}
		</div>
	);
}

function CareerSegment({
	segment: s,
	isLast,
}: {
	segment: SegmentView;
	isLast: boolean;
}) {
	const external = s.kind === "external";
	const place = placeOf(s);
	const seq = external
		? dots(s.seqInferredL1, s.seqInferredL2)
		: dots(s.seqL1, s.seqL2, s.seqL3);

	return (
		<li
			className="grid grid-cols-[1rem_minmax(0,1fr)] gap-x-2"
			id={`exp-${s.id}`}
		>
			<span className="flex flex-col items-center pt-2">
				<span className="flex h-(--text-base--line-height) items-center">
					<span
						aria-hidden="true"
						className="size-2.5 shrink-0 rounded-full bg-border"
					/>
				</span>
				{!isLast && <span className="w-px flex-1 bg-border" />}
			</span>

			<div className={isLast ? "" : "pb-3"}>
				<div className="px-3 py-2">
					<div className="flex items-start justify-between gap-2">
						<div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1 text-base">
							{place && <span className="font-medium text-fg">{place}</span>}
							<span className={place ? "text-fg" : "font-medium text-fg"}>
								{s.title || "（无岗位）"}
							</span>
							{s.level && (
								<span className="text-fg-secondary text-xs">{s.level}</span>
							)}
							{s.experienceType !== "work" && (
								<Tag size="small" variant="filled">
									{EXPERIENCE_TYPE_NAMES[s.experienceType]}
								</Tag>
							)}
							{external && (
								<Tag size="small" variant="filled">
									外部
								</Tag>
							)}
						</div>
						{!s.derived ? (
							<StatusBadge tone="pending">待处理</StatusBadge>
						) : (
							s.unanswered && (
								<StatusBadge tone="interrupted">未能完整解析</StatusBadge>
							)
						)}
					</div>

					<div className="mt-0.5 flex flex-wrap items-baseline gap-x-2 text-fg-secondary text-xs">
						<span className="tabular-nums">
							{dots(period(s.startDate, s.endDate), duration(s.months))}
						</span>
						{seq && <span>{external ? `${seq}（推断）` : seq}</span>}
					</div>

					{!external && s.departmentPath && (
						<p className="mt-0.5 text-fg-tertiary text-xs">
							{s.departmentPath}
						</p>
					)}

					<SkillPills skills={s.skills} />

					{s.description && (
						<p className="read-cjk mt-2 text-fg-secondary text-base" lang="zh">
							{s.description}
						</p>
					)}
				</div>
			</div>
		</li>
	);
}
