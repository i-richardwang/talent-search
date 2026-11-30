import { useBlocker } from "@tanstack/react-router";
import { EyeIcon, LinkIcon, PlusIcon, TrashIcon } from "lucide-react";
import { useRef, useState } from "react";
import { emptyTouch, TouchFields } from "#/components/touch-fields";
import { ActionIcon } from "#/components/ui/action-icon";
import { Alert } from "#/components/ui/alert";
import { Block } from "#/components/ui/block";
import { Button } from "#/components/ui/button";
import { Form } from "#/components/ui/form";
import { Input, TextArea } from "#/components/ui/input";
import {
	confirmModal,
	Modal,
	ModalBody,
	ModalFooter,
} from "#/components/ui/modal";
import { Radio, RadioGroup } from "#/components/ui/radio";
import { Text } from "#/components/ui/text";
import { toast } from "#/components/ui/toast";
import { EDUCATION_LADDER } from "#/corpus/contract";
import type { IdentityCandidate } from "#/identity/match";
import type { Decision } from "#/ingestion/decision";
import { experienceDates, type Resume } from "#/ingestion/resume";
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
	afterClose,
	candidates,
	capturedOn,
	filename,
	initial,
	initialTouch,
	notice,
	onDecision,
	taskId,
}: {
	afterClose: () => void;
	candidates: IdentityCandidate[];
	capturedOn: string;
	filename: string;
	initial: Resume | null;
	initialTouch: Touch | null;
	notice?: string;
	onDecision: (c: Decision) => Promise<void>;
	taskId: string;
}) {
	const [open, setOpen] = useState(true);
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
	// 有疑似重复档案时让 HR 在右侧明确选择归属（关联某人或独立入池），弹窗表脚始终只有一枚主按钮
	const [target, setTarget] = useState<string>(
		candidates.length === 0 ? "new" : "",
	);
	const [submitting, setSubmitting] = useState(false);
	const [dirty, setDirty] = useState(false);

	const discard = useRef<Promise<boolean> | null>(null);
	const parsedTouch = optionalTouchSchema.safeParse(touch);
	const pendingTouch = parsedTouch.success ? parsedTouch.data : null;
	const invalidTouch = !parsedTouch.success;
	const draft: Resume = {
		...profile,
		experiences: jobs.map((job) => job.value),
	};
	const jobErrors = jobs.map(({ value }) => experienceDates(value, capturedOn));
	const hasJobDateError = jobErrors.some((e) =>
		Boolean(e.start.error || e.end.error),
	);
	const chosenCandidate = candidates.find((c) => c.personId === target);

	function confirmDiscard() {
		if (discard.current) return discard.current;
		const { promise, resolve } = Promise.withResolvers<boolean>();
		discard.current = promise;
		confirmModal({
			content: "放弃后，这份简历的修改不会保存。",
			okText: "放弃修改",
			onCancel: () => resolve(false),
			onOk: () => resolve(true),
			title: "放弃未保存的修改？",
		});
		void promise.then(() => {
			discard.current = null;
		});
		return promise;
	}

	useBlocker({
		disabled: !open || (!dirty && !submitting),
		enableBeforeUnload: open && (dirty || submitting),
		shouldBlockFn: async ({ next }) =>
			submitting ||
			(next.routeId !== "/pools" && dirty && !(await confirmDiscard())),
	});

	async function dismiss() {
		if (!submitting && (!dirty || (await confirmDiscard()))) setOpen(false);
	}

	function markDirty() {
		if (!dirty) setDirty(true);
	}

	function updateJob(
		id: string,
		key: keyof Resume["experiences"][number],
		value: string,
	) {
		markDirty();
		setJobs((current) =>
			current.map((job) =>
				job.id === id ? { ...job, value: { ...job.value, [key]: value } } : job,
			),
		);
	}

	async function decide(choice: Decision) {
		if (submitting) return;
		setSubmitting(true);
		try {
			await onDecision(choice);
			setOpen(false);
		} finally {
			setSubmitting(false);
		}
	}

	const canSubmit =
		!submitting &&
		!invalidTouch &&
		!hasJobDateError &&
		Boolean(draft.name.trim()) &&
		(target === "new" || chosenCandidate !== undefined);

	function choose(value: string) {
		if (target !== value) markDirty();
		setTarget(value);
	}

	function showDecisionError(error: unknown) {
		toast.error(error instanceof Error ? error.message : "操作未完成");
	}

	async function submit() {
		if (!canSubmit) return;
		try {
			await decide(
				chosenCandidate
					? {
							action: "link",
							personId: chosenCandidate.personId,
							draft,
							touch: pendingTouch,
						}
					: { action: "new", draft, touch: pendingTouch },
			);
		} catch (error) {
			showDecisionError(error);
		}
	}

	function confirmAbandonImport() {
		confirmModal({
			title: "放弃这份简历的导入？",
			content:
				"这次导入的原件将无法再从此记录打开，简历草稿和附带的联系记录也会清除。此操作无法撤销。",
			okText: "放弃导入",
			onOk: async () => {
				try {
					await decide({ action: "cancel" });
				} catch (error) {
					showDecisionError(error);
					throw error;
				}
			},
		});
	}

	return (
		<Modal
			afterClose={afterClose}
			className="max-w-(--container-page)"
			closable={!submitting}
			onCancel={() => void dismiss()}
			open={open}
			title={`确认简历 · ${filename}`}
		>
			<ModalBody className="flex flex-col gap-4">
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
											disabled={submitting}
											onChange={(e) => {
												markDirty();
												setProfile({ ...profile, name: e.target.value });
											}}
											placeholder="候选人姓名"
											required
											value={draft.name}
										/>
									</Form.Field>
									<Form.Field
										label="学校"
										layout="vertical"
										name="resume-school"
									>
										<Input
											disabled={submitting}
											onChange={(e) => {
												markDirty();
												setProfile({ ...profile, school: e.target.value });
											}}
											placeholder="毕业院校"
											value={draft.school}
										/>
									</Form.Field>
								</div>

								<Form.Field label="学历" layout="vertical">
									<RadioGroup
										aria-label="学历"
										className="flex flex-wrap gap-x-4 gap-y-2"
										disabled={submitting}
										onChange={(education) => {
											markDirty();
											setProfile({
												...profile,
												education:
													EDUCATION_LADDER.find((item) => item === education) ??
													"",
											});
										}}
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

								<div className="grid gap-4 sm:grid-cols-2">
									{(
										[
											["phone", "电话", "", "手机号或座机"],
											["wechat", "微信", "", "微信号"],
											["email", "邮箱", "sm:col-span-2", "电子邮箱"],
										] as const
									).map(([key, label, span, placeholder]) => (
										<div className={span || undefined} key={key}>
											<Form.Field
												label={label}
												layout="vertical"
												name={`contact-${key}`}
											>
												<Input
													disabled={submitting}
													onChange={(e) => {
														markDirty();
														setProfile({
															...profile,
															contacts: {
																...draft.contacts,
																[key]: e.target.value,
															},
														});
													}}
													placeholder={placeholder}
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

								{jobs.map(({ id, value: job }, i) => {
									const err = jobErrors[i];
									return (
										<Block gap={12} key={id} padding={16} variant="outlined">
											<div className="flex items-center justify-between gap-2">
												<Text size="sm" weight="medium">
													工作经历 {i + 1}
												</Text>
												<ActionIcon
													disabled={submitting}
													icon={TrashIcon}
													onClick={() => {
														markDirty();
														setJobs((current) =>
															current.filter((item) => item.id !== id),
														);
													}}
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
														disabled={submitting}
														onChange={(e) =>
															updateJob(id, "company", e.target.value)
														}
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
														disabled={submitting}
														onChange={(e) =>
															updateJob(id, "title", e.target.value)
														}
														placeholder="担任岗位"
														value={job.title}
													/>
												</Form.Field>
												<Form.Field
													error={err?.start.error}
													label="开始日期"
													layout="vertical"
													name={`job-${id}-start`}
												>
													<Input
														disabled={submitting}
														invalid={Boolean(err?.start.error)}
														onChange={(e) =>
															updateJob(id, "start", e.target.value)
														}
														placeholder="如 2022-06"
														value={job.start}
													/>
												</Form.Field>
												<Form.Field
													error={err?.end.error}
													label="结束日期或至今"
													layout="vertical"
													name={`job-${id}-end`}
												>
													<Input
														disabled={submitting}
														invalid={Boolean(err?.end.error)}
														onChange={(e) =>
															updateJob(id, "end", e.target.value)
														}
														placeholder="如 2024-09 或 至今"
														value={job.end}
													/>
												</Form.Field>
											</div>

											<Form.Field
												label="职责原文"
												layout="vertical"
												name={`job-${id}-description`}
											>
												<TextArea
													disabled={submitting}
													onChange={(e) =>
														updateJob(id, "description", e.target.value)
													}
													rows={4}
													value={job.description}
												/>
											</Form.Field>
										</Block>
									);
								})}

								<div>
									<Button
										disabled={submitting}
										icon={PlusIcon}
										onClick={() => {
											markDirty();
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
											]);
										}}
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
									disabled={submitting}
									error={parsedTouch.error?.issues[0]?.message}
									onChange={(next) => {
										markDirty();
										setTouch(next);
									}}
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
							<RadioGroup
								aria-label="选择简历归属"
								className="flex flex-col gap-3"
								disabled={submitting}
								onChange={choose}
								value={target}
							>
								{candidates.map((m) => (
									<Block
										clickable
										gap={12}
										key={m.personId}
										onClick={() => {
											if (!submitting) choose(m.personId);
										}}
										padding={16}
										selected={target === m.personId}
										variant="outlined"
									>
										<Radio className="w-full" value={m.personId}>
											<span className="flex flex-col gap-0.5">
												<Text weight="medium">{m.name}</Text>
												{(m.school || m.education) && (
													<Text size="xs" type="secondary">
														{dots(m.school, m.education)}
													</Text>
												)}
											</span>
										</Radio>
										{m.jobs.length > 0 && (
											<ul className="flex flex-col gap-1.5 ps-6 text-fg-secondary text-xs">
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
									</Block>
								))}
								<Block
									clickable
									gap={4}
									onClick={() => {
										if (!submitting) choose("new");
									}}
									padding={16}
									selected={target === "new"}
									variant="outlined"
								>
									<Radio className="w-full" value="new">
										<span className="flex flex-col gap-0.5">
											<Text weight="medium">不是同一人，作为独立人才入池</Text>
											<Text size="xs" type="secondary">
												不关联上述档案，为这份简历新建独立人员档案。
											</Text>
										</span>
									</Radio>
								</Block>
							</RadioGroup>
						) : (
							<Block gap={8} padding={16} variant="outlined">
								<Text size="sm" type="secondary">
									未发现重复档案。确认左侧姓名、经历与起止日期无误后，点击「作为独立人才入池」完成导入。
								</Text>
							</Block>
						)}
					</div>
				</div>
			</ModalBody>

			<ModalFooter bordered className="flex-wrap justify-between">
				<Button
					disabled={submitting}
					onClick={confirmAbandonImport}
					type="text"
				>
					放弃导入
				</Button>
				<Button
					disabled={!canSubmit}
					icon={chosenCandidate ? LinkIcon : undefined}
					loading={submitting}
					onClick={submit}
					type="primary"
				>
					{chosenCandidate
						? `关联到「${chosenCandidate.name}」`
						: target === "new" || candidates.length === 0
							? "作为独立人才入池"
							: "请选择归属后入池"}
				</Button>
			</ModalFooter>
		</Modal>
	);
}
