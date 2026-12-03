import { PlusIcon, TrashIcon } from "lucide-react";
import { ActionIcon } from "#/components/ui/action-icon";
import { Button } from "#/components/ui/button";
import { Checkbox } from "#/components/ui/checkbox";
import { DatePicker } from "#/components/ui/date-picker";
import { Form } from "#/components/ui/form";
import { Input, TextArea } from "#/components/ui/input";
import { Radio, RadioGroup } from "#/components/ui/radio";
import { Text } from "#/components/ui/text";
import { experienceTypeOf } from "#/ingestion/resume";
import {
	EXPERIENCE_TYPE_NAMES,
	EXPERIENCE_TYPES,
	isExperienceType,
} from "#/lib/experience";
import type { ResumeDraft } from "../-lib/resume-draft";

/** 简历上的每一段工作经历，日期按原件的收到日校验。 */
export function ExperienceFields({
	form,
	capturedOn,
	disabled,
}: {
	form: ResumeDraft;
	/** 原件的收到日：任职起止不能晚于它所在的月份 */
	capturedOn: string;
	disabled: boolean;
}) {
	const latest = capturedOn.slice(0, 7);
	const { jobs, updateJob } = form;
	return (
		<section className="flex flex-col gap-3 py-5">
			<div className="flex items-center justify-between gap-2">
				<Text size="sm" weight="medium">
					工作经历
				</Text>
				<Button
					disabled={disabled}
					icon={PlusIcon}
					onClick={form.addJob}
					size="small"
					type="text"
				>
					添加经历
				</Button>
			</div>

			{jobs.length > 0 && (
				<div className="flex flex-col divide-y divide-border-secondary">
					{jobs.map(({ id, value: job, errors }, i) => (
						<div
							className="flex flex-col gap-3 py-4 first:pt-1 last:pb-0"
							key={id}
						>
							<div className="flex items-start justify-between gap-2">
								<Form.Field label="经历类型" layout="vertical">
									<RadioGroup
										aria-label={`第 ${i + 1} 段经历类型`}
										className="flex flex-wrap gap-x-4 gap-y-1.5"
										disabled={disabled}
										onChange={(nextType) => {
											if (isExperienceType(nextType))
												updateJob(id, "type", nextType);
										}}
										value={experienceTypeOf(job)}
									>
										{EXPERIENCE_TYPES.map((t) => (
											<Radio key={t} value={t}>
												{EXPERIENCE_TYPE_NAMES[t]}
											</Radio>
										))}
									</RadioGroup>
								</Form.Field>
								<ActionIcon
									disabled={disabled}
									icon={TrashIcon}
									onClick={() => form.removeJob(id)}
									size="small"
									title={`删除第 ${i + 1} 段经历`}
								/>
							</div>

							<div className="grid items-start gap-3 sm:grid-cols-2">
								<Form.Field
									label="公司"
									layout="vertical"
									name={`job-${id}-company`}
								>
									<Input
										disabled={disabled}
										onChange={(e) => updateJob(id, "company", e.target.value)}
										placeholder="公司名称"
										value={job.company}
									/>
								</Form.Field>
								<Form.Field
									label="岗位"
									layout="vertical"
									name={`job-${id}-title`}
								>
									<Input
										disabled={disabled}
										onChange={(e) => updateJob(id, "title", e.target.value)}
										placeholder="担任岗位"
										value={job.title}
									/>
								</Form.Field>
								<Form.Field
									error={errors?.start.error}
									label="开始日期"
									layout="vertical"
									name={`job-${id}-start`}
								>
									<DatePicker
										disabled={disabled}
										invalid={Boolean(errors?.start.error)}
										max={latest}
										onChange={(next) => updateJob(id, "start", next ?? "")}
										picker="month"
										value={job.start || null}
									/>
								</Form.Field>
								<Form.Field
									error={errors?.end.error}
									label="结束日期"
									layout="vertical"
									name={`job-${id}-end`}
								>
									<div className="flex items-center gap-3">
										<DatePicker
											className="min-w-0 flex-1"
											disabled={disabled || job.end === "至今"}
											invalid={Boolean(errors?.end.error)}
											max={latest}
											min={
												/^\d{4}-\d{2}$/.test(job.start) ? job.start : undefined
											}
											onChange={(next) => updateJob(id, "end", next ?? "")}
											picker="month"
											value={job.end === "至今" ? null : job.end || null}
										/>
										<Checkbox
											checked={job.end === "至今"}
											className="shrink-0"
											disabled={disabled}
											onChange={(current) =>
												updateJob(id, "end", current ? "至今" : "")
											}
										>
											至今
										</Checkbox>
									</div>
								</Form.Field>
							</div>

							<Form.Field
								label="职责原文"
								layout="vertical"
								name={`job-${id}-description`}
							>
								<TextArea
									disabled={disabled}
									onChange={(e) => updateJob(id, "description", e.target.value)}
									rows={3}
									value={job.description}
								/>
							</Form.Field>
						</div>
					))}
				</div>
			)}
		</section>
	);
}
