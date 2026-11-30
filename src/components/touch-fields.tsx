import { Form } from "#/components/ui/form";
import { Input, TextArea } from "#/components/ui/input";
import { Radio, RadioGroup } from "#/components/ui/radio";
import { TOUCH_INTENTS, type Touch } from "#/ingestion/touch";

export const emptyTouch: Touch = {
	touched: null,
	intent: null,
	nextFollowUp: null,
	notes: "",
};

/** 联系记录字段组：自带纵向字段排布与跟进日期就地校验提示。 */
export function TouchFields({
	disabled,
	error,
	value,
	onChange,
}: {
	disabled?: boolean;
	error?: string;
	value: Touch;
	onChange: (value: Touch) => void;
}) {
	const dateOrderInvalid = Boolean(
		value.touched && value.nextFollowUp && value.nextFollowUp < value.touched,
	);
	const followUpError = dateOrderInvalid
		? "下次跟进日期不能早于联系日期"
		: undefined;
	const generalError = !dateOrderInvalid ? error : undefined;

	return (
		<div className="flex flex-col gap-4">
			<div className="grid items-start gap-4 sm:grid-cols-2">
				<Form.Field label="接触日期" layout="vertical" name="touched">
					<Input
						disabled={disabled}
						onChange={(e) =>
							onChange({ ...value, touched: e.target.value || null })
						}
						type="date"
						value={value.touched ?? ""}
					/>
				</Form.Field>
				<Form.Field
					error={followUpError}
					label="下次跟进日期"
					layout="vertical"
					name="nextFollowUp"
				>
					<Input
						disabled={disabled}
						invalid={dateOrderInvalid}
						min={value.touched ?? undefined}
						onChange={(e) =>
							onChange({ ...value, nextFollowUp: e.target.value || null })
						}
						type="date"
						value={value.nextFollowUp ?? ""}
					/>
				</Form.Field>
			</div>
			<Form.Field label="求职状态" layout="vertical" name="intent">
				<RadioGroup
					disabled={disabled}
					aria-label="求职状态"
					className="flex flex-wrap gap-x-4 gap-y-2"
					onChange={(v) =>
						onChange({
							...value,
							intent: TOUCH_INTENTS.find((i) => i === v) ?? null,
						})
					}
					value={value.intent ?? ""}
				>
					<Radio value="">未填写</Radio>
					{TOUCH_INTENTS.map((i) => (
						<Radio key={i} value={i}>
							{i}
						</Radio>
					))}
				</RadioGroup>
			</Form.Field>
			<Form.Field label="接触备注" layout="vertical" name="notes">
				<TextArea
					disabled={disabled}
					maxLength={2000}
					onChange={(e) => onChange({ ...value, notes: e.target.value })}
					placeholder="记录本次沟通要点、顾虑或后续安排…"
					rows={3}
					value={value.notes}
				/>
			</Form.Field>
			{generalError && (
				<p className="ui-form-field-error" role="alert">
					{generalError}
				</p>
			)}
		</div>
	);
}
