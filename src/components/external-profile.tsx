import { DescriptionsItem } from "#/components/ui/descriptions";
import { Tag } from "#/components/ui/tag";
import { dots } from "#/lib/format";
import type { PersonDetail } from "#/search/result";
import { AddToPool } from "./add-to-pool";
import { usePoolPermissions } from "./pool-permissions";

export function ExternalProfile({
	person,
}: {
	person: PersonDetail["person"];
}) {
	const { operate } = usePoolPermissions();
	return (
		<>
			<DescriptionsItem label="最近公司">
				{person.recentCompany || "—"}
			</DescriptionsItem>
			<DescriptionsItem label="最近岗位">
				{person.recentTitle || "—"}
			</DescriptionsItem>
			<DescriptionsItem label="求职状态">
				<span className="inline-flex flex-wrap items-center gap-2">
					{person.touchIntent ? (
						<Tag size="small">{person.touchIntent}</Tag>
					) : (
						"—"
					)}
					{person.lastTouchedAt && (
						<span className="text-fg-secondary text-xs tabular-nums">
							最近联系 {person.lastTouchedAt}
						</span>
					)}
				</span>
			</DescriptionsItem>
			<DescriptionsItem label="下次跟进">
				<span className="tabular-nums">{person.nextFollowUpAt ?? "—"}</span>
			</DescriptionsItem>
			<DescriptionsItem label="所属人才池">
				{person.pools.length > 0 ? (
					<span className="inline-flex flex-wrap gap-1.5">
						{person.pools.map((pool) => (
							<Tag key={pool} size="small" variant="outlined">
								{pool}
							</Tag>
						))}
					</span>
				) : (
					"—"
				)}
				{operate && (
					<AddToPool people={[person.personId]} memberships={person.pools} />
				)}
			</DescriptionsItem>
			<DescriptionsItem label="学历">
				{dots(person.educationLevel, person.school, person.schoolTier) || "—"}
			</DescriptionsItem>
		</>
	);
}
