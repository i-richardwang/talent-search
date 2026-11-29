import { EyeIcon, LinkIcon, PlusIcon, TrashIcon } from "lucide-react";
import { useState } from "react";
import { emptyTouch, TouchFields } from "#/components/touch-fields";
import { ActionIcon } from "#/components/ui/action-icon";
import { Alert } from "#/components/ui/alert";
import { Block } from "#/components/ui/block";
import { Button } from "#/components/ui/button";
import { Form } from "#/components/ui/form";
import { Input, TextArea } from "#/components/ui/input";
import { ModalFooter } from "#/components/ui/modal";
import { Segmented } from "#/components/ui/segmented";
import { Text } from "#/components/ui/text";
import { EDUCATION_LADDER } from "#/corpus/contract";
import type { IdentityCandidate } from "#/identity/match";
import type { Decision } from "#/ingestion/decision";
import type { Resume } from "#/ingestion/resume";
import { optionalTouchSchema, type Touch } from "#/ingestion/touch";
import { dots } from "#/lib/format";

const blank: Resume = {
	name: "",
	school: "",
	education: "",
	contacts: { phone: "", email: "", wechat: "" },
	experiences: [],
};

export function ResumeReview({
	initial,
	initialTouch,
	notice,
	taskId,
	candidates,
	onDecision,
}: {
	initial: Resume | null;
	initialTouch: Touch | null;
	notice?: string;
	taskId: string;
	candidates: IdentityCandidate[];
	onDecision: (c: Decision) => Promise<void>;
}) {
	const [touch, setTouch] = useState(initialTouch ?? emptyTouch);
	const [profile, setProfile] = useState(() => {
		const { experiences: _, ...fields } = initial ?? blank;
		return fields;
	});
	const [jobs, setJobs] = useState(() =>
		(initial ?? blank).experiences.map((value) => ({
			id: crypto.randomUUID(),
			value,
		})),
	);
	const parsedTouch = optionalTouchSchema.safeParse(touch);
	const pendingTouch = parsedTouch.success ? parsedTouch.data : null;
	const invalidTouch = !parsedTouch.success;
	const draft: Resume = {
		...profile,
		experiences: jobs.map((job) => job.value),
	};

	function updateJob(
		id: string,
		key: keyof Resume["experiences"][number],
		value: string,
	) {
		setJobs((current) =>
			current.map((job) =>
				job.id === id ? { ...job, value: { ...job.value, [key]: value } } : job,
			),
		);
	}

	return (
		<div className="flex flex-col">
			<div className="flex flex-col gap-4 px-4 pb-4">
				{notice && <Alert title={notice} type="warning" />}
				<div className="grid gap-4 md:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
					<Block gap={16} padding={20} variant="filled">
						<div className="flex items-center justify-between gap-2">
							<Text weight="medium">本次简历</Text>
							<Button
								icon={EyeIcon}
								render={
									<a
										href={`/api/resumes/pending/${encodeURIComponent(taskId)}`}
										rel="noreferrer"
										target="_blank"
									/>
								}
								size="small"
							>
								预览本次原件
							</Button>
						</div>

						<div className="flex flex-col gap-4">
							<Block gap={16} padding={16} variant="outlined">
								<div className="grid gap-4 sm:grid-cols-2">
									<Form.Field label="姓名" layout="vertical" name="resume-name">
										<Input
											onChange={(e) =>
												setProfile({ ...profile, name: e.target.value })
											}
											value={draft.name}
										/>
									</Form.Field>
									<Form.Field
										label="学校"
										layout="vertical"
										name="resume-school"
									>
										<Input
											onChange={(e) =>
												setProfile({ ...profile, school: e.target.value })
											}
											value={draft.school}
										/>
									</Form.Field>
								</div>

								<Form.Field label="学历" layout="vertical">
									<Segmented
										aria-label="学历"
										onChange={(education) =>
											setProfile({ ...profile, education })
										}
										options={[
											{ value: "", label: "未知" },
											...EDUCATION_LADDER.map((value) => ({
												value,
												label: value,
											})),
										]}
										size="small"
										value={draft.education}
									/>
								</Form.Field>

								<div className="grid gap-4 sm:grid-cols-2">
									{(
										[
											["phone", "电话", ""],
											["wechat", "微信", ""],
											["email", "邮箱", "sm:col-span-2"],
										] as const
									).map(([key, label, span]) => (
										<div className={span || undefined} key={key}>
											<Form.Field
												label={label}
												layout="vertical"
												name={`contact-${key}`}
											>
												<Input
													onChange={(e) =>
														setProfile({
															...profile,
															contacts: {
																...draft.contacts,
																[key]: e.target.value,
															},
														})
													}
													value={draft.contacts[key]}
												/>
											</Form.Field>
										</div>
									))}
								</div>
							</Block>

							<div className="flex flex-col gap-3">
								<div className="flex items-center justify-between gap-2">
									<Text size="sm" type="secondary" weight="medium">
										工作经历（{jobs.length}）
									</Text>
									<Text size="xs" type="tertiary">
										无明确时间的项目可并入对应工作职责
									</Text>
								</div>

								{jobs.map(({ id, value: job }, i) => (
									<Block gap={12} key={id} padding={16} variant="outlined">
										<div className="flex items-center justify-between gap-2">
											<Text size="sm" weight="medium">
												工作经历 {i + 1}
											</Text>
											<ActionIcon
												icon={TrashIcon}
												onClick={() =>
													setJobs((current) =>
														current.filter((item) => item.id !== id),
													)
												}
												size="small"
												title={`删除第 ${i + 1} 段经历`}
											/>
										</div>

										<div className="grid gap-3 sm:grid-cols-2">
											{(
												[
													["company", "公司"],
													["title", "岗位"],
													["start", "开始日期"],
													["end", "结束日期或至今"],
												] as const
											).map(([key, label]) => (
												<Form.Field
													key={key}
													label={label}
													layout="vertical"
													name={`job-${id}-${key}`}
												>
													<Input
														onChange={(e) => updateJob(id, key, e.target.value)}
														value={job[key]}
													/>
												</Form.Field>
											))}
										</div>

										<Form.Field
											label="职责原文"
											layout="vertical"
											name={`job-${id}-description`}
										>
											<TextArea
												onChange={(e) =>
													updateJob(id, "description", e.target.value)
												}
												rows={4}
												value={job.description}
											/>
										</Form.Field>
									</Block>
								))}

								<div>
									<Button
										icon={PlusIcon}
										onClick={() =>
											setJobs((current) => [
												...current,
												{
													id: crypto.randomUUID(),
													value: {
														company: "",
														title: "",
														start: "",
														end: "",
														description: "",
													},
												},
											])
										}
										size="small"
									>
										添加经历
									</Button>
								</div>
							</div>

							<Block gap={12} padding={16} variant="outlined">
								<Text size="sm" type="secondary" weight="medium">
									联系记录（选填）
								</Text>
								<TouchFields
									error={parsedTouch.error?.issues[0]?.message}
									onChange={setTouch}
									value={touch}
								/>
							</Block>
						</div>
					</Block>

					<div className="flex flex-col gap-3">
						<Text size="sm" type="secondary" weight="medium">
							{candidates.length > 0
								? `可能为同一人的已有档案（${candidates.length}）`
								: "确认说明"}
						</Text>
						{candidates.length > 0 ? (
							candidates.map((m) => (
								<Block
									gap={12}
									key={m.personId}
									padding={16}
									variant="outlined"
								>
									<div className="flex flex-col gap-0.5">
										<Text weight="medium">{m.name}</Text>
										{(m.school || m.education) && (
											<Text size="xs" type="secondary">
												{dots(m.school, m.education)}
											</Text>
										)}
									</div>
									{m.jobs.length > 0 && (
										<ul className="flex flex-col gap-1.5 text-fg-secondary text-xs">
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
									<Button
										block
										disabled={invalidTouch}
										icon={LinkIcon}
										onClick={() =>
											onDecision({
												action: "link",
												personId: m.personId,
												draft,
												touch: pendingTouch,
											})
										}
										type="primary"
									>
										是同一人，关联这份简历
									</Button>
								</Block>
							))
						) : (
							<Block gap={8} padding={16} variant="outlined">
								<Text size="sm" type="secondary">
									未发现重复档案。确认左侧姓名、经历与起止日期无误后，点击「作为独立人才入池」完成导入。
								</Text>
							</Block>
						)}
					</div>
				</div>
			</div>

			<ModalFooter className="flex-wrap justify-between" sticky>
				<Button onClick={() => onDecision({ action: "cancel" })} type="text">
					放弃导入
				</Button>
				<Button
					disabled={invalidTouch}
					onClick={() =>
						onDecision({
							action: "new",
							draft,
							touch: pendingTouch,
						})
					}
					type={candidates.length === 0 ? "primary" : "default"}
				>
					作为独立人才入池
				</Button>
			</ModalFooter>
		</div>
	);
}
