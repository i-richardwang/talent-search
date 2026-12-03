import { TrashIcon } from "lucide-react";
import { ActionIcon } from "#/components/ui/action-icon";
import { Block } from "#/components/ui/block";
import { Text } from "#/components/ui/text";
import type { Resume } from "#/ingestion/resume";
import { educationSpan } from "#/lib/education";
import { dots } from "#/lib/format";

type Education = NonNullable<Resume["educations"]>[number];

/** 简历上最高学历以外的几段教育，读错了的可以去掉。 */
export function OtherEducations({
	educations,
	disabled,
	onRemove,
}: {
	educations: readonly { ed: Education; index: number }[];
	disabled: boolean;
	onRemove: (index: number) => void;
}) {
	if (!educations.length) return null;
	return (
		<Block gap={8} paddingBlock={10} paddingInline={12}>
			<Text size="xs" type="secondary" weight="medium">
				其他教育经历
			</Text>
			<ul className="flex flex-col gap-2 text-fg-secondary text-xs">
				{educations.map(({ ed, index }) => {
					const span = educationSpan(ed.start, ed.end, ed.graduationYear);
					return (
						<li
							className="flex flex-wrap items-center justify-between gap-2"
							key={index}
						>
							<span className="min-w-0">
								{dots(ed.school, ed.education, ed.major, ed.schoolTier)}
							</span>
							<span className="flex shrink-0 items-center gap-1.5">
								{span && (
									<span className="text-fg-tertiary tabular-nums">{span}</span>
								)}
								<ActionIcon
									disabled={disabled}
									icon={TrashIcon}
									onClick={() => onRemove(index)}
									size="small"
									title="去掉这段教育经历"
								/>
							</span>
						</li>
					);
				})}
			</ul>
		</Block>
	);
}
