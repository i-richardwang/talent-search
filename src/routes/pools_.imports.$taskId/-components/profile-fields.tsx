import { Form } from "#/components/ui/form";
import { Input } from "#/components/ui/input";
import { Radio, RadioGroup } from "#/components/ui/radio";
import { Text } from "#/components/ui/text";
import { EDUCATION_LADDER } from "#/corpus/contract";
import type { ResumeDraft } from "../-lib/resume-draft";
import { OtherEducations } from "./other-educations";

const CONTACTS = [
	["phone", "电话", "", "手机号或座机"],
	["wechat", "微信", "", "微信号"],
	["email", "邮箱", "sm:col-span-2", "电子邮箱"],
] as const;

/** 这个人是谁：姓名、最高学历、来源渠道和联系方式。 */
export function ProfileFields({
	form,
	disabled,
}: {
	form: ResumeDraft;
	disabled: boolean;
}) {
	const { draft, setProfile } = form;
	return (
		<section className="flex flex-col gap-4 py-5">
			<Text size="sm" weight="medium">
				基本信息与联系方式
			</Text>
			<div className="grid gap-3.5 sm:grid-cols-2">
				<Form.Field label="姓名" layout="vertical" name="resume-name">
					<Input
						disabled={disabled}
						onChange={(e) => setProfile({ name: e.target.value })}
						placeholder="候选人姓名"
						required
						value={draft.name}
					/>
				</Form.Field>
				<Form.Field label="学校" layout="vertical" name="resume-school">
					<Input
						disabled={disabled}
						onChange={(e) => setProfile({ school: e.target.value })}
						placeholder="毕业院校"
						value={draft.school}
					/>
				</Form.Field>
				<Form.Field label="专业" layout="vertical" name="resume-major">
					<Input
						disabled={disabled}
						onChange={(e) => setProfile({ major: e.target.value })}
						placeholder="所学专业"
						value={draft.major ?? ""}
					/>
				</Form.Field>
				<Form.Field
					error={form.yearError}
					label="毕业年份"
					layout="vertical"
					name="resume-graduation-year"
				>
					<Input
						disabled={disabled}
						invalid={Boolean(form.yearError)}
						onChange={(e) => form.setGradYearText(e.target.value)}
						placeholder="如 2026"
						value={form.gradYearText}
					/>
				</Form.Field>
				<div className="sm:col-span-2">
					<Form.Field
						label="来源渠道"
						layout="vertical"
						name="resume-recruitment"
					>
						<Input
							disabled={disabled}
							onChange={(e) => setProfile({ recruitment: e.target.value })}
							placeholder="如 社招、校招、实习、主动寻访"
							value={draft.recruitment ?? ""}
						/>
					</Form.Field>
				</div>
			</div>

			<Form.Field label="学历" layout="vertical">
				<RadioGroup
					aria-label="学历"
					className="flex flex-wrap gap-x-4 gap-y-2"
					disabled={disabled}
					onChange={(education) =>
						setProfile({
							education:
								EDUCATION_LADDER.find((item) => item === education) ?? "",
						})
					}
					value={draft.education}
				>
					<Radio value="">未知</Radio>
					{EDUCATION_LADDER.map((value) => (
						<Radio key={value} value={value}>
							{value}
						</Radio>
					))}
				</RadioGroup>
			</Form.Field>

			<OtherEducations
				disabled={disabled}
				educations={form.otherEducations}
				onRemove={form.removeEducation}
			/>

			<div className="grid gap-3.5 sm:grid-cols-2">
				{CONTACTS.map(([key, label, span, placeholder]) => (
					<div className={span || undefined} key={key}>
						<Form.Field label={label} layout="vertical" name={`contact-${key}`}>
							<Input
								disabled={disabled}
								onChange={(e) =>
									setProfile({
										contacts: { ...draft.contacts, [key]: e.target.value },
									})
								}
								placeholder={placeholder}
								value={draft.contacts[key]}
							/>
						</Form.Field>
					</div>
				))}
			</div>
		</section>
	);
}
