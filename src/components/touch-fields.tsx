import { DatePicker } from "#/components/ui/date-picker";
import { Form } from "#/components/ui/form";
import { TextArea } from "#/components/ui/input";
import { Radio, RadioGroup } from "#/components/ui/radio";
import { INTENT_UNKNOWN, STATUS_FIELD } from "#/kernel/person-status";
import {
	TOUCH_INTENTS,
	TOUCH_NOTES_MAX,
	type Touch,
	type TouchChange,
} from "#/kernel/touch";

export const emptyTouch: Touch = {
	touched: null,
	intent: null,
	nextFollowUp: null,
	notes: "",
};

export function TouchFields<T extends TouchChange>({
	disabled,
	error,
	value,
	onChange,
	revising = false,
}: {
	disabled?: boolean;
	error?: string;
	value: T;
	onChange: (value: T) => void;
	revising?: boolean;
}) {
	const dateOrderInvalid = Boolean(
		value.touched && value.nextFollowUp && value.nextFollowUp < value.touched,
	);
	const followUpError = dateOrderInvalid
		? `${STATUS_FIELD.nextFollowUp}不能早于联系日期`
		: undefined;
	const generalError = !dateOrderInvalid ? error : undefined;
	const dateHint = (date?: string | null) =>
		revising ? (date === undefined ? "保持原值" : "清空日期") : undefined;

	return (
		<div className="@container flex flex-col gap-4">
			<div className="grid items-start gap-4 @sm:grid-cols-2">
				<Form.Field label="联系日期" layout="vertical" name="touched">
					<DatePicker
						disabled={disabled}
						onChange={(touched) => onChange({ ...value, touched })}
						placeholder={dateHint(value.touched)}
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
						placeholder={dateHint(value.nextFollowUp)}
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
							intent:
								v === "keep"
									? undefined
									: (TOUCH_INTENTS.find((i) => i === v) ?? null),
						})
					}
					value={
						revising && value.intent === undefined
							? "keep"
							: (value.intent ?? "")
					}
				>
					{revising && <Radio value="keep">保持原值</Radio>}
					{TOUCH_INTENTS.map((i) => (
						<Radio key={i} value={i}>
							{i}
						</Radio>
					))}
					<Radio value="">{revising ? "清空意向" : INTENT_UNKNOWN[1]}</Radio>
				</RadioGroup>
			</Form.Field>
			<Form.Field
				label={revising ? "追加备注" : STATUS_FIELD.touchNote}
				layout="vertical"
				name="notes"
			>
				<TextArea
					disabled={disabled}
					maxLength={TOUCH_NOTES_MAX}
					onChange={(e) =>
						onChange(
							revising
								? { ...value, appendNotes: e.target.value || undefined }
								: { ...value, notes: e.target.value },
						)
					}
					placeholder={
						revising
							? "只写要补充的内容，原备注会保留"
							: "记录本次沟通要点、顾虑或后续安排…"
					}
					rows={3}
					value={(revising ? value.appendNotes : value.notes) ?? ""}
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
