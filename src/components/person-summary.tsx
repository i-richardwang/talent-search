import { Link, useRouter } from "@tanstack/react-router";
import { PlusIcon } from "lucide-react";
import { dots } from "#/lib/format";
import { intentOf, roleLine, STATUS_FIELD } from "#/lib/person-status";
import type { PersonDetail } from "#/search/result";
import type { ResumeSource } from "#/server/resume-files";
import { dropMember } from "#/server/talent-functions";
import { AddToPool } from "./add-to-pool";
import { hasContacts, PersonContacts } from "./person-contacts";
import { OwnerMenu } from "./person-owner";
import { DayText, FollowUpDate, IntentTag } from "./person-status";
import { usePoolPermissions } from "./pool-permissions";
import { ActionIcon } from "./ui/action-icon";
import { CopyButton } from "./ui/copy-button";
import { Descriptions, DescriptionsItem } from "./ui/descriptions";
import { confirmModal } from "./ui/modal";
import { Tag } from "./ui/tag";
import { Text } from "./ui/text";
import { TextLink } from "./ui/text-link";
import { toast } from "./ui/toast";

type Person = PersonDetail["person"];

/** 页头左边：名字和编号。员工的工号后面一枚复制钮，复制成功只换图标。 */
export function PersonTitle({ person }: { person: Person }) {
	return (
		<span className="flex min-w-0 items-center gap-2">
			<span className="truncate" title={person.name}>
				{person.name}
			</span>
			{person.empId && (
				<span className="flex shrink-0 items-center gap-0.5 font-normal">
					<Text className="tabular-nums" size="xs" type="secondary">
						{person.empId}
					</Text>
					<CopyButton content={person.empId} size="small" title="复制工号" />
				</span>
			)}
		</span>
	);
}

/**
 * 概要：第一行是这个人现在在哪做什么（`roleLine`），
 * 下面是几条属性。员工写序列、入职和渠道；外部候选人写求职意向、跟进、联系方式和所在人才池。
 */
export function PersonSummary({
	person,
	owner,
	sources,
	today,
}: {
	person: Person;
	owner: PersonDetail["owner"];
	sources: ResumeSource[];
	today: string;
}) {
	const external = person.talentType === "外部候选人";
	const role = roleLine(person);
	return (
		<section aria-label="概要" className="flex min-w-0 flex-col gap-2">
			{role ? (
				<Text weight="medium">{role}</Text>
			) : (
				<Text type="tertiary">暂无岗位信息</Text>
			)}
			{external ? (
				<CandidateFacts
					owner={owner}
					person={person}
					sources={sources}
					today={today}
				/>
			) : (
				<EmployeeFacts person={person} />
			)}
		</section>
	);
}

function EmployeeFacts({ person }: { person: Person }) {
	const facts = [
		["序列", dots(person.curSeqL1, person.curSeqL2, person.curSeqL3)],
		["入职", person.hireDate ?? ""],
		["渠道", person.recruitment],
	].filter(([, value]) => value);
	if (!facts.length) return null;
	return (
		<Descriptions>
			{facts.map(([label, value]) => (
				<DescriptionsItem key={label} label={label}>
					<span className="tabular-nums">{value}</span>
				</DescriptionsItem>
			))}
		</Descriptions>
	);
}

function CandidateFacts({
	person,
	owner,
	sources,
	today,
}: {
	person: Person;
	owner: PersonDetail["owner"];
	sources: ResumeSource[];
	today: string;
}) {
	const latest = sources.find((s) => s.latest) ?? sources[0];
	return (
		<Descriptions>
			<DescriptionsItem label={STATUS_FIELD.intent}>
				<IntentTag intent={intentOf(person)} />
			</DescriptionsItem>
			{person.nextFollowUpAt && (
				<DescriptionsItem label={STATUS_FIELD.nextFollowUp}>
					<FollowUpDate date={person.nextFollowUpAt} today={today} />
				</DescriptionsItem>
			)}
			{person.lastTouchedAt && (
				<DescriptionsItem label={STATUS_FIELD.lastTouched}>
					<DayText date={person.lastTouchedAt} today={today} />
				</DescriptionsItem>
			)}
			<DescriptionsItem label={STATUS_FIELD.owner}>
				<OwnerMenu
					key={person.personId}
					owner={owner}
					personId={person.personId}
				/>
			</DescriptionsItem>
			{latest && hasContacts(latest.contacts) && (
				<DescriptionsItem label="联系方式">
					<PersonContacts contacts={latest.contacts} />
				</DescriptionsItem>
			)}
			<DescriptionsItem label="所在人才池">
				<PoolTags person={person} sources={sources} />
			</DescriptionsItem>
		</Descriptions>
	);
}

/**
 * 所在人才池：一个池一枚标签，点名字去那个池；能移出时标签带关闭钮，后面一个「+」加入人才池。
 * 池里的这个人是谁加进来的（或管理员）才能移出。
 */
function PoolTags({
	person,
	sources,
}: {
	person: Person;
	sources: ResumeSource[];
}) {
	const router = useRouter();
	const { operate } = usePoolPermissions();
	const latest = new Map(
		sources.filter((s) => s.latest).map((s) => [s.pool, s]),
	);

	function remove(source: ResumeSource) {
		confirmModal({
			title: `从「${source.pool}」移出？`,
			content: `这个人在「${source.pool}」里的简历和联系方式会一起移除，不能恢复。别的人才池或人事档案里还有这个人时，联系记录会保留。`,
			okText: "移出",
			onOk: async () => {
				try {
					await dropMember({
						data: { pool: source.pool_id, person: person.personId },
					});
					toast.success(`已移出「${source.pool}」`);
					await router.invalidate();
				} catch (e) {
					toast.error("没能移出人才池，请稍后重试");
					throw e;
				}
			},
		});
	}

	return (
		<span className="flex flex-wrap items-center gap-1">
			{person.pools.map((pool) => {
				const source = latest.get(pool);
				return (
					<Tag
						closable={Boolean(source?.can_remove)}
						key={pool}
						onClose={() => source && remove(source)}
						size="small"
					>
						{source ? (
							<TextLink
								render={
									<Link
										search={{
											page: undefined,
											poolId: source.pool_id,
											q: "",
											tab: undefined,
										}}
										to="/pools"
									/>
								}
							>
								{pool}
							</TextLink>
						) : (
							pool
						)}
					</Tag>
				);
			})}
			{operate && (
				<AddToPool
					memberships={person.pools}
					people={[person.personId]}
					trigger={(open, loading) => (
						<ActionIcon
							disabled={loading}
							icon={PlusIcon}
							onClick={open}
							size="small"
							title="加入人才池"
						/>
					)}
				/>
			)}
		</span>
	);
}
