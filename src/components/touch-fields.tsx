import { useId } from "react";
import { Input } from "#/components/ui/input";
import { Radio, RadioGroup } from "#/components/ui/radio";
import { TOUCH_INTENTS, type Touch } from "#/ingestion/touch";

export const emptyTouch: Touch = { touched: null, notes: "" };
export function TouchFields({
	value,
	onChange,
	error,
}: {
	value: Touch;
	error?: string;
	onChange: (value: Touch) => void;
}) {
	const id = useId();
	return (
		<div className="grid gap-2 sm:grid-cols-2">
			<label htmlFor={`${id}-date`}>
				接触日期
				<Input
					id={`${id}-date`}
					type="date"
					value={value.touched ?? ""}
					onChange={(e) =>
						onChange({ ...value, touched: e.target.value || null })
					}
				/>
			</label>
			<label htmlFor={`${id}-follow`}>
				下次跟进日期
				<Input
					id={`${id}-follow`}
					type="date"
					min={value.touched ?? undefined}
					value={value.nextFollowUp ?? ""}
					onChange={(e) =>
						onChange({ ...value, nextFollowUp: e.target.value || null })
					}
				/>
			</label>
			<fieldset className="sm:col-span-2">
				<legend>求职状态</legend>
				<RadioGroup
					aria-label="求职状态"
					className="flex flex-wrap gap-2"
					value={value.intent ?? ""}
					onChange={(v) =>
						onChange({
							...value,
							intent: TOUCH_INTENTS.find((i) => i === v) ?? null,
						})
					}
				>
					<Radio value="">未填写</Radio>
					{TOUCH_INTENTS.map((i) => (
						<Radio value={i} key={i}>
							{i}
						</Radio>
					))}
				</RadioGroup>
			</fieldset>
			<label className="sm:col-span-2" htmlFor={`${id}-notes`}>
				接触备注
				<Input
					id={`${id}-notes`}
					maxLength={2000}
					value={value.notes}
					onChange={(e) => onChange({ ...value, notes: e.target.value })}
				/>
			</label>
			{error && (
				<p role="alert" className="sm:col-span-2">
					{error}
				</p>
			)}
		</div>
	);
}
