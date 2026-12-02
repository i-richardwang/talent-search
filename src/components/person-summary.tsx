import { Link } from "@tanstack/react-router";
import { EyeIcon, PlusIcon } from "lucide-react";
import { dots, localDate } from "#/lib/format";
import { overseasValue } from "#/search/dimensions";
import type { PersonDetail, PersonOwnerSummary } from "#/search/result";
import type { ResumeSource } from "#/server/resume-files";
import type { PersonListData } from "#/server/sourcing-lists";
import { AddToPool } from "./add-to-pool";
import { PersonContacts } from "./person-contacts";
import { PersonListMatches } from "./person-lists";
import { PersonOwner } from "./person-owner";
import { touchIntentColor } from "./person-touches";
import { usePoolPermissions } from "./pool-permissions";
import { resumeUrl } from "./resume-sources";
import { ActionIcon } from "./ui/action-icon";
import { Avatar } from "./ui/avatar";
import { Block } from "./ui/block";
import { Button } from "./ui/button";
import { Icon } from "./ui/icon";
import { Tag } from "./ui/tag";

/** 窄顶栏只放姓名与短工号，避免身份文案挤压人名。 */
export function PersonIdentity({ person }: { person: PersonDetail["person"] }) {
	return (
		<span className="flex min-w-0 items-baseline gap-2">
			<span className="truncate" title={person.name}>
				{person.name}
			</span>
			{person.empId && (
				<span className="shrink-0 font-normal text-fg-secondary text-xs tabular-nums">
					{person.empId}
				</span>
			)}
		</span>
	);
}

/** 人员名片：compact 供抽屉和搜索右栏使用，hero 供独立档案页顶部使用。 */
export function PersonSummary({
	person,
	owner,
	sources,
	lists,
	currentTurnIds,
	variant = "compact",
	resumePreview = "link",
}: {
	person: PersonDetail["person"];
	owner?: PersonOwnerSummary;
	sources: ResumeSource[];
	lists?: PersonListData;
	currentTurnIds?: readonly string[];
	variant?: "compact" | "hero";
	/** 简历预览行为：默认外链打开，传入回调则就地切换视图，hidden 隐藏入口。 */
	resumePreview?: "link" | "hidden" | (() => void);
}) {
	const { operate } = usePoolPermissions();
	const external = person.talentType === "外部候选人";
	const latest = sources.find((s) => s.latest) ?? sources[0];
	const latestFile =
		sources.find((s) => s.has_file && s.latest) ??
		sources.find((s) => s.has_file);
	const hasContacts = Boolean(
		latest && Object.values(latest.contacts).some(Boolean),
	);
	const poolIdByName = new Map(sources.map((s) => [s.pool, s.pool_id]));
	const previewResume =
		latestFile &&
		resumePreview !== "hidden" &&
		(typeof resumePreview === "function" ? (
			<Button
				className="ms-auto"
				icon={<Icon icon={EyeIcon} size={14} />}
				onClick={resumePreview}
				outdent="end"
				size="small"
				type="text"
			>
				预览简历
			</Button>
		) : (
			<Button
				className="ms-auto"
				icon={<Icon icon={EyeIcon} size={14} />}
				outdent="end"
				render={
					<a href={resumeUrl(latestFile.id)} rel="noreferrer" target="_blank" />
				}
				size="small"
				type="text"
			>
				预览简历
			</Button>
		));
	const matches = lists?.matches.filter((m) => !m.inList);
	const education = dots(
		person.educationLevel,
		person.school,
		person.major,
		person.graduationYear ? `${person.graduationYear}届` : "",
		person.schoolTier,
	);
	const educationLine = dots(
		education,
		person.overseasEducated ? "海外学历" : "",
	);
	const role = external
		? dots(person.recentTitle, person.recentCompany)
		: variant === "hero"
			? dots(person.curTitle, person.curLevel, person.curDept)
			: dots(person.curTitle, person.curLevel);
	const attributes = [
		["序列", dots(person.curSeqL1, person.curSeqL2, person.curSeqL3)],
		["入职", person.hireDate],
		["渠道", person.recruitment],
		["学历", education],
		["海外学历", overseasValue(person.overseasEducated)],
	];

	return (
		<section
			aria-label="人员摘要"
			className={
				variant === "hero"
					? "flex min-w-0 flex-col gap-4"
					: "flex min-w-0 flex-col gap-3"
			}
		>
			{variant === "hero" ? (
				<div className="flex items-start gap-3.5">
					<Avatar
						className="mt-0.5 shrink-0"
						seed={person.personId}
						size={48}
					/>
					<div className="flex min-w-0 flex-col gap-1">
						<div className="flex flex-wrap items-center gap-2">
							<h1 className="font-semibold text-fg text-xl leading-tight">
								{person.name}
							</h1>
							<Tag size="small" variant="filled">
								{person.empId ?? person.talentType}
							</Tag>
							{external && person.recruitment && (
								<Tag size="small" variant="filled">
									{person.recruitment}
								</Tag>
							)}
						</div>
						<p className="text-fg-secondary text-sm">
							{role || "暂无岗位信息"}
							{external && educationLine && (
								<span className="text-fg-tertiary"> · {educationLine}</span>
							)}
						</p>
					</div>
				</div>
			) : (
				<div className="flex flex-col gap-1">
					<div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-base">
						{role ? (
							<span className="font-medium text-fg">{role}</span>
						) : (
							<span className="text-fg-tertiary">暂无岗位信息</span>
						)}
						{external ? (
							<>
								<Tag size="small" variant="filled">
									{person.talentType}
								</Tag>
								{person.recruitment && (
									<Tag size="small" variant="filled">
										{person.recruitment}
									</Tag>
								)}
							</>
						) : (
							person.curDept && (
								<span className="text-fg-secondary">{person.curDept}</span>
							)
						)}
					</div>
					{external && educationLine && (
						<p className="text-fg-secondary text-xs">{educationLine}</p>
					)}
				</div>
			)}

			{!external && attributes.some(([, value]) => Boolean(value)) && (
				<div className="flex flex-wrap items-baseline gap-x-3.5 gap-y-1 text-xs">
					{attributes.map(
						([label, value]) =>
							value && (
								<span
									className="inline-flex items-baseline gap-1 tabular-nums"
									key={label}
								>
									<span className="text-fg-tertiary">{label}</span>
									<span className="text-fg">{value}</span>
								</span>
							),
					)}
				</div>
			)}

			{external && (
				<>
					<Block
						className="bg-container-secondary text-xs"
						gap={8}
						paddingBlock={8}
						paddingInline={12}
						variant="filled"
					>
						<div className="flex flex-wrap items-center gap-x-3 gap-y-1">
							<Tag
								color={touchIntentColor(person.touchIntent)}
								size="small"
								variant="filled"
							>
								{person.touchIntent || "未触达"}
							</Tag>
							{person.lastTouchedAt && (
								<span className="text-fg-secondary tabular-nums">
									最近联系 {person.lastTouchedAt}
								</span>
							)}
							{person.nextFollowUpAt && (
								<span
									className={
										person.nextFollowUpAt <= localDate(new Date())
											? "font-medium text-warning tabular-nums"
											: "text-fg-secondary tabular-nums"
									}
								>
									下次跟进 {person.nextFollowUpAt}
								</span>
							)}
							{!hasContacts && previewResume}
						</div>
						{latest && hasContacts && (
							<div className="flex flex-wrap items-center justify-between gap-1 border-border-secondary border-t pt-2">
								<PersonContacts contacts={latest.contacts} />
								{previewResume}
							</div>
						)}
						{owner && (
							<PersonOwner
								key={person.personId}
								owner={owner}
								personId={person.personId}
							/>
						)}
					</Block>
					{(person.pools.length > 0 || operate) && (
						<div className="flex flex-wrap items-center gap-1.5">
							<span className="text-fg-tertiary text-xs">人才池</span>
							{person.pools.length > 0 ? (
								person.pools.map((pool) => {
									const poolId = poolIdByName.get(pool);
									return (
										<Tag key={pool} size="small" variant="filled">
											{poolId ? (
												<Link
													className="text-inherit hover:text-fg"
													search={{
														page: undefined,
														poolId,
														q: "",
														tab: undefined,
													}}
													to="/pools"
												>
													{pool}
												</Link>
											) : (
												pool
											)}
										</Tag>
									);
								})
							) : (
								<span className="text-fg-tertiary text-xs">未加入</span>
							)}
							{operate && (
								<AddToPool
									label="加入其他人才池"
									people={[person.personId]}
									memberships={person.pools}
									trigger={(open, loading) => (
										<ActionIcon
											disabled={loading}
											icon={PlusIcon}
											onClick={open}
											size="small"
											title="加入其他人才池"
										/>
									)}
								/>
							)}
						</div>
					)}
				</>
			)}
			{matches && (
				<PersonListMatches
					compact
					currentTurnIds={currentTurnIds}
					matches={matches}
					person={person.personId}
				/>
			)}
		</section>
	);
}
