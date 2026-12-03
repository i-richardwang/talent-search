import { DatePicker } from "#/components/ui/date-picker";
import { Form } from "#/components/ui/form";
import { TextArea } from "#/components/ui/input";
import { Radio, RadioGroup } from "#/components/ui/radio";
import { TOUCH_INTENTS, type Touch } from "#/ingestion/touch";
import { INTENT_UNKNOWN, STATUS_FIELD } from "#/lib/person-status";

export const emptyTouch: Touch = {
	touched: null,
	intent: null,
	nextFollowUp: null,
	notes: "",
};

/** 联系记录的几项：登记联系和上传简历时附带的联系记录共用，下次跟进早于联系日期时就地提示。 */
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
		? `${STATUS_FIELD.nextFollowUp}不能早于联系日期`
		: undefined;
	const generalError = !dateOrderInvalid ? error : undefined;

	return (
		<div className="flex flex-col gap-4">
			<div className="grid items-start gap-4 sm:grid-cols-2">
				<Form.Field label="联系日期" layout="vertical" name="touched">
					<DatePicker
						disabled={disabled}
						onChange={(touched) => onChange({ ...value, touched })}
						value={value.touched ?? null}
					/>
				</Form.Field>
				<Form.Field
					error={followUpError}
					label={STATUS_FIELD.nextFollowUp}
					layout="vertical"
					name="nextFollowUp"
				>
					<DatePicker
						disabled={disabled}
						invalid={dateOrderInvalid}
						min={value.touched ?? undefined}
						onChange={(nextFollowUp) => onChange({ ...value, nextFollowUp })}
						value={value.nextFollowUp ?? null}
					/>
				</Form.Field>
			</div>
			<Form.Field label={STATUS_FIELD.intent} layout="vertical" name="intent">
				<RadioGroup
					disabled={disabled}
					aria-label={STATUS_FIELD.intent}
					className="flex flex-wrap gap-x-4 gap-y-2"
					onChange={(v) =>
						onChange({
							...value,
							intent: TOUCH_INTENTS.find((i) => i === v) ?? null,
						})
					}
					value={value.intent ?? ""}
				>
					{TOUCH_INTENTS.map((i) => (
						<Radio key={i} value={i}>
							{i}
						</Radio>
					))}
					{/* 这次没问出意向：人员状态表里就是「已联系未明确」 */}
					<Radio value="">{INTENT_UNKNOWN[1]}</Radio>
				</RadioGroup>
			</Form.Field>
			<Form.Field label={STATUS_FIELD.touchNote} layout="vertical" name="notes">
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
