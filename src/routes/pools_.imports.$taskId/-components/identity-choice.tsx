import { Radio, RadioGroup } from "#/components/ui/radio";
import { Text } from "#/components/ui/text";
import type { IdentityCandidate } from "#/identity/match";
import { dots } from "#/lib/format";

/** 人才库里已经有相似的人：HR 选这份简历是其中哪一位，或者都不是。 */
export function IdentityChoice({
	candidates,
	value,
	disabled,
	onChange,
}: {
	candidates: IdentityCandidate[];
	/** 选中的人员编号；「都不是」是 `new`，还没选是空串。 */
	value: string;
	disabled: boolean;
	onChange: (value: string) => void;
}) {
	return (
		<section className="flex flex-col gap-3 pb-5">
			<Text size="sm" weight="medium">
				人才库里有相似的人，这份简历是谁的？
			</Text>
			<RadioGroup
				aria-label="这份简历是谁的"
				className="flex flex-col gap-1"
				disabled={disabled}
				onChange={onChange}
				value={value}
			>
				{candidates.map((m) => (
					<Radio key={m.personId} row value={m.personId}>
						<span className="flex flex-col gap-0.5">
							<Text weight="medium">{m.name}</Text>
							{(m.school || m.education) && (
								<Text size="xs" type="secondary">
									{dots(m.school, m.education)}
								</Text>
							)}
							{m.jobs.length > 0 && (
								<ul className="flex flex-col gap-0.5 text-fg-secondary text-xs">
									{m.jobs.map((j) => (
										<li
											className="flex flex-wrap items-baseline justify-between gap-x-2"
											key={j.id}
										>
											<span>{dots(j.company, j.title)}</span>
											<span className="text-fg-tertiary tabular-nums">
												{j.start} 至 {j.end ?? "今"}
											</span>
										</li>
									))}
								</ul>
							)}
						</span>
					</Radio>
				))}
				<Radio row value="new">
					<Text weight="medium">都不是，作为新的人入池</Text>
				</Radio>
			</RadioGroup>
		</section>
	);
}
