import type { Assembly } from "#/capabilities/admin/assembly";
import { Descriptions, DescriptionsItem } from "#/components/ui/descriptions";
import { GroupCard } from "#/components/ui/group-card";
import { Tag } from "#/components/ui/tag";
import { dots } from "#/kernel/format";

function Tags({ labels }: { labels: string[] }) {
	return (
		<span className="flex flex-wrap gap-1.5">
			{labels.map((label) => (
				<Tag key={label} size="small">
					{label}
				</Tag>
			))}
		</span>
	);
}

export function AssemblyCard({ assembly }: { assembly: Assembly }) {
	const enabled = assembly.modules.filter((m) => m.enabled);
	const disabled = assembly.modules.filter((m) => !m.enabled);
	return (
		<GroupCard
			desc={dots(assembly.editionLabel, assembly.instanceName)}
			title="系统装配"
		>
			<Descriptions size="small">
				<DescriptionsItem label="已启用">
					{enabled.length > 0 ? (
						<Tags labels={enabled.map((m) => m.label)} />
					) : (
						"只保留人才搜索"
					)}
				</DescriptionsItem>
				{disabled.length > 0 && (
					<DescriptionsItem label="未启用">
						<Tags labels={disabled.map((m) => m.label)} />
					</DescriptionsItem>
				)}
				<DescriptionsItem label="后台任务">
					<Tags labels={assembly.queues} />
				</DescriptionsItem>
				{assembly.capabilities.map((capability) => (
					<DescriptionsItem key={capability.label} label={capability.label}>
						<Tag color={capability.ready ? "success" : undefined} size="small">
							{capability.status}
						</Tag>
					</DescriptionsItem>
				))}
			</Descriptions>
		</GroupCard>
	);
}
