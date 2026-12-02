import { Link, useBlocker } from "@tanstack/react-router";
import {
	ChevronLeftIcon,
	ChevronRightIcon,
	ExternalLinkIcon,
	LinkIcon,
	PlusIcon,
	TrashIcon,
} from "lucide-react";
import { useRef, useState } from "react";
import { emptyTouch, TouchFields } from "#/components/touch-fields";
import { ActionIcon } from "#/components/ui/action-icon";
import { Alert } from "#/components/ui/alert";
import { Block } from "#/components/ui/block";
import { Breadcrumb } from "#/components/ui/breadcrumb";
import { Button } from "#/components/ui/button";
import { Form } from "#/components/ui/form";
import { Input, TextArea } from "#/components/ui/input";
import { confirmModal } from "#/components/ui/modal";
import { Radio, RadioGroup } from "#/components/ui/radio";
import { ScrollArea } from "#/components/ui/scroll-area";
import { Tabs } from "#/components/ui/tabs";
import { Tag } from "#/components/ui/tag";
import { Text } from "#/components/ui/text";
import { toast } from "#/components/ui/toast";
import { EDUCATION_LADDER, educationRank } from "#/corpus/contract";
import type { IdentityCandidate } from "#/identity/match";
import type { Decision } from "#/ingestion/decision";
import { experienceDates, type Resume } from "#/ingestion/resume";
import { optionalTouchSchema, type Touch } from "#/ingestion/touch";
import {
	EXPERIENCE_TYPE_NAMES,
	EXPERIENCE_TYPES,
	isExperienceType,
} from "#/lib/experience";
import { dots } from "#/lib/format";
import { PageHeader } from "#/routes/-components/page-header";
import { poolSearch } from "./-search";

type EducationDraft = NonNullable<Resume["educations"]>[number];

function topEducationIndex(educations: readonly EducationDraft[]): number {
	let bestIndex = -1;
	let bestRank = -1;
	let bestYear = -1;
	for (let i = 0; i < educations.length; i++) {
		const ed = educations[i];
		if (!ed) continue;
		const rank = educationRank(ed.education) ?? 0;
		const year = ed.graduationYear ?? 0;
		if (
			bestIndex < 0 ||
			rank > bestRank ||
			(rank === bestRank && year > bestYear)
		) {
			bestIndex = i;
			bestRank = rank;
			bestYear = year;
		}
	}
	return bestIndex;
}

function syncTopEducation(
	educations: readonly EducationDraft[] | undefined,
	patch: Partial<
		Pick<EducationDraft, "school" | "major" | "education" | "graduationYear">
	>,
): EducationDraft[] | undefined {
	if (!educations?.length) return educations ? [...educations] : undefined;
	const index = topEducationIndex(educations);
	if (index < 0) return [...educations];
	return educations.map((ed, i) => (i === index ? { ...ed, ...patch } : ed));
}

function reviewEducationSpan(ed: EducationDraft): string {
	if (ed.start && ed.end) return `${ed.start} 至 ${ed.end}`;
	if (ed.start && ed.graduationYear)
		return `${ed.start} 至 ${ed.graduationYear} 届`;
	if (ed.start) return `${ed.start} 入学`;
	if (ed.end) return `${ed.end} 毕业`;
	if (ed.graduationYear) return `${ed.graduationYear} 届`;
	return "";
}

const blank: Resume = {
	name: "",
	school: "",
	major: "",
	graduationYear: null,
	recruitment: "",
	education: "",
	contacts: { phone: "", email: "", wechat: "" },
	experiences: [],
};

export function ResumeReview({
	candidates,
	capturedOn,
	filename,
	initial,
	initialTouch,
	notice,
	onDecision,
	poolName,
	queue = [],
	taskId,
	onNavigateQueue,
}: {
	candidates: IdentityCandidate[];
	capturedOn: string;
	filename: string;
	initial: Resume | null;
	initialTouch: Touch | null;
	notice?: string;
	onDecision: (c: Decision) => Promise<void>;
	poolName?: string;
	queue?: readonly { id: string; filename: string }[];
	taskId: string;
	onNavigateQueue?: (nextTaskId: string) => void;
}) {
	const [pane, setPane] = useState<"form" | "pdf">("form");
	const [touch, setTouch] = useState(initialTouch ?? emptyTouch);
	const [profile, setProfile] = useState(() => {
		const { experiences: _, ...fields } = initial ?? blank;
		return fields;
	});
	const [gradYearText, setGradYearText] = useState(() =>
		initial?.graduationYear ? String(initial.graduationYear) : "",
	);
	const [jobs, setJobs] = useState(() =>
		(initial ?? blank).experiences.map((value) => ({
			id: crypto.randomUUID(),
			value: { ...value, type: value.type ?? ("work" as const) },
		})),
	);
	const [target, setTarget] = useState<string>(
		candidates.length === 0 ? "new" : "",
	);
	const [submitting, setSubmitting] = useState(false);
	const [dirty, setDirty] = useState(false);

	const discard = useRef<Promise<boolean> | null>(null);
	const parsedTouch = optionalTouchSchema.safeParse(touch);
	const pendingTouch = parsedTouch.success ? parsedTouch.data : null;
	const invalidTouch = !parsedTouch.success;
	const trimmedGradYear = gradYearText.trim();
	const parsedGradYear = !trimmedGradYear
		? { value: null, error: undefined }
		: /^\d{4}$/.test(trimmedGradYear) &&
				Number(trimmedGradYear) >= 1950 &&
				Number(trimmedGradYear) <= 2100
			? { value: Number(trimmedGradYear), error: undefined }
			: { value: null, error: "请输入 4 位毕业年份（如 2026）" };
	const topEdIdx = topEducationIndex(profile.educations ?? []);
	const draft: Resume = {
		...profile,
		graduationYear: parsedGradYear.value,
		educations: syncTopEducation(profile.educations, {
			school: profile.school,
			major: profile.major ?? "",
			education: profile.education,
			graduationYear: parsedGradYear.value,
		}),
		experiences: jobs.map((job) => job.value),
	};
	const jobErrors = jobs.map(({ value }) => experienceDates(value, capturedOn));
	const hasJobDateError = jobErrors.some((e) =>
		Boolean(e.start.error || e.end.error),
	);
	const chosenCandidate = candidates.find((c) => c.personId === target);

	const queueIndex = queue.findIndex((item) => item.id === taskId);
	const prevTask = queueIndex > 0 ? queue[queueIndex - 1] : undefined;
	const nextTask =
		queueIndex >= 0 && queueIndex < queue.length - 1
			? queue[queueIndex + 1]
			: undefined;

	function confirmDiscard() {
		if (discard.current) return discard.current;
		const { promise, resolve } = Promise.withResolvers<boolean>();
		discard.current = promise;
		confirmModal({
			content: "离开后，这份简历尚未提交的修改不会保存。",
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
		disabled: !dirty && !submitting,
		enableBeforeUnload: dirty || submitting,
		shouldBlockFn: async () =>
			submitting || (dirty && !(await confirmDiscard())),
	});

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
		setDirty(false);
		try {
			await onDecision(choice);
		} catch (error) {
			setDirty(true);
			throw error;
		} finally {
			setSubmitting(false);
		}
	}

	const canSubmit =
		!submitting &&
		!invalidTouch &&
		!hasJobDateError &&
		!parsedGradYear.error &&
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

	const pdfUrl = `/api/resumes/pending/${encodeURIComponent(taskId)}`;

	return (
		<div className="flex min-h-0 flex-1 flex-col bg-container">
			<PageHeader
				leadingAction={
					<div className="flex min-w-0 items-center gap-2">
						<Breadcrumb
							className="ms-1.5"
							items={[
								{
									key: "pools",
									label: "外部人才池",
									render: (
										<Link
											search={poolSearch({ all: true, tab: "imports" })}
											to="/pools"
										/>
									),
								},
								{
									key: "file",
									label: filename,
								},
							]}
						/>
						{poolName && <Tag size="small">{poolName}</Tag>}
					</div>
				}
				right={
					<div className="flex items-center gap-2">
						{queue.length > 1 && onNavigateQueue && (
							<div className="flex items-center gap-1 border-border-secondary border-e pe-2">
								<Text className="me-1 tabular-nums" size="xs" type="secondary">
									{queueIndex >= 0 ? queueIndex + 1 : 1} / {queue.length}
								</Text>
								<ActionIcon
									disabled={!prevTask || submitting}
									icon={ChevronLeftIcon}
									onClick={() => prevTask && onNavigateQueue(prevTask.id)}
									size="header"
									title={
										prevTask ? `上一份：${prevTask.filename}` : "上一份待确认"
									}
								/>
								<ActionIcon
									disabled={!nextTask || submitting}
									icon={ChevronRightIcon}
									onClick={() => nextTask && onNavigateQueue(nextTask.id)}
									size="header"
									title={
										nextTask ? `下一份：${nextTask.filename}` : "下一份待确认"
									}
								/>
							</div>
						)}
						<ActionIcon
							aria-label="在新标签页打开原件"
							icon={ExternalLinkIcon}
							render={<a href={pdfUrl} rel="noreferrer" target="_blank" />}
							size="header"
							title="在新标签页打开原件"
						/>
					</div>
				}
				title={null}
			/>

			<div className="border-border-secondary border-b px-4 py-2 md:hidden">
				<Tabs
					activeKey={pane}
					items={[
						{ key: "form", label: "确认信息" },
						{ key: "pdf", label: "简历原件" },
					]}
					onChange={(next) => setPane(next === "pdf" ? "pdf" : "form")}
					variant="rounded"
				/>
			</div>

			<main
				className="grid min-h-0 flex-1 grid-cols-1 border-border-secondary border-t md:grid-cols-2"
				id="main"
				tabIndex={-1}
			>
				{/* 左半屏：全视口 PDF 原件预览 */}
				<section
					aria-label="简历原件预览"
					className={
						pane === "pdf"
							? "flex min-h-0 flex-col border-border-secondary bg-container-secondary md:border-e"
							: "hidden min-h-0 flex-col border-border-secondary bg-container-secondary md:flex md:border-e"
					}
				>
					<iframe
						className="min-h-0 w-full flex-1 border-0 bg-container"
						src={`${pdfUrl}#navpanes=0`}
						title={`简历原件 · ${filename}`}
					/>
				</section>

				{/* 右半屏：独立滚动的确认与归属表单 */}
				<section
					aria-label="候选人信息确认"
					className={
						pane === "form"
							? "flex min-h-0 flex-col"
							: "hidden min-h-0 flex-col md:flex"
					}
				>
					<ScrollArea className="min-h-0 flex-1">
						<div className="mx-auto flex w-full max-w-2xl flex-col divide-y divide-border-secondary px-6 py-5">
							{notice && (
								<div className="pb-4">
									<Alert title={notice} type="warning" />
								</div>
							)}

							<section className="flex flex-col gap-3 pb-5">
								{candidates.length > 0 ? (
									<>
										<Text size="sm" weight="medium">
											选择简历归属（发现 {candidates.length} 份疑似重复档案）
										</Text>
										<RadioGroup
											aria-label="选择简历归属"
											className="flex flex-col gap-2.5"
											disabled={submitting}
											onChange={choose}
											value={target}
										>
											{candidates.map((m) => (
												<Block
													clickable
													gap={10}
													key={m.personId}
													onClick={() => {
														if (!submitting) choose(m.personId);
													}}
													padding={12}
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
														<ul className="flex flex-col gap-1 ps-6 text-fg-secondary text-xs">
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
												padding={12}
												selected={target === "new"}
												variant="outlined"
											>
												<Radio className="w-full" value="new">
													<span className="flex flex-col gap-0.5">
														<Text weight="medium">
															不是同一人，作为独立人才入池
														</Text>
														<Text size="xs" type="secondary">
															不关联上述档案，为这份简历新建独立人员档案。
														</Text>
													</span>
												</Radio>
											</Block>
										</RadioGroup>
									</>
								) : (
									<Text size="sm" type="secondary">
										未发现重复档案。对照左侧原件确认下方信息无误后，点击右下角「作为独立人才入池」完成导入。
									</Text>
								)}
							</section>

							<section className="flex flex-col gap-4 py-5">
								<Text size="sm" weight="medium">
									基本信息与联系方式
								</Text>
								<div className="grid gap-3.5 sm:grid-cols-2">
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
									<Form.Field
										label="专业"
										layout="vertical"
										name="resume-major"
									>
										<Input
											disabled={submitting}
											onChange={(e) => {
												markDirty();
												setProfile({ ...profile, major: e.target.value });
											}}
											placeholder="所学专业"
											value={draft.major ?? ""}
										/>
									</Form.Field>
									<Form.Field
										error={parsedGradYear.error}
										label="毕业年份"
										layout="vertical"
										name="resume-graduation-year"
									>
										<Input
											disabled={submitting}
											invalid={Boolean(parsedGradYear.error)}
											onChange={(e) => {
												markDirty();
												setGradYearText(e.target.value);
											}}
											placeholder="如 2026"
											value={gradYearText}
										/>
									</Form.Field>
									<div className="sm:col-span-2">
										<Form.Field
											label="来源渠道"
											layout="vertical"
											name="resume-recruitment"
										>
											<Input
												disabled={submitting}
												onChange={(e) => {
													markDirty();
													setProfile({
														...profile,
														recruitment: e.target.value,
													});
												}}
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

								{draft.educations && draft.educations.length > 0 && (
									<div className="flex flex-col gap-2 rounded-md border border-border-secondary bg-container-secondary px-3 py-2.5">
										<Text size="xs" type="secondary" weight="medium">
											解析出的教育经历（{draft.educations.length}）
										</Text>
										<ul className="flex flex-col gap-2 text-fg-secondary text-xs">
											{draft.educations.map((ed, index) => {
												const span = reviewEducationSpan(ed);
												const isTop = index === topEdIdx;
												return (
													<li
														className="flex flex-wrap items-center justify-between gap-2"
														key={[
															ed.school,
															ed.education,
															ed.major,
															ed.start,
															ed.end,
															ed.graduationYear ?? "",
														].join("|")}
													>
														<div className="flex min-w-0 flex-wrap items-center gap-1.5">
															<span>
																{dots(
																	ed.school,
																	ed.education,
																	ed.major,
																	ed.schoolTier,
																)}
															</span>
															{isTop && (
																<Tag size="small" variant="filled">
																	最高学历（随上方同步）
																</Tag>
															)}
														</div>
														<div className="flex shrink-0 items-center gap-1.5">
															{span && (
																<span className="text-fg-tertiary tabular-nums">
																	{span}
																</span>
															)}
															{draft.educations &&
																draft.educations.length > 1 && (
																	<ActionIcon
																		disabled={submitting}
																		icon={TrashIcon}
																		onClick={() => {
																			markDirty();
																			setProfile((current) => ({
																				...current,
																				educations: (
																					current.educations ?? []
																				).filter((_, i) => i !== index),
																			}));
																		}}
																		size="small"
																		title="移除这段教育经历"
																	/>
																)}
														</div>
													</li>
												);
											})}
										</ul>
									</div>
								)}

								<div className="grid gap-3.5 sm:grid-cols-2">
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
							</section>

							<section className="flex flex-col gap-3 py-5">
								<div className="flex items-center justify-between gap-2">
									<div className="flex flex-wrap items-baseline gap-2">
										<Text size="sm" weight="medium">
											工作经历（{jobs.length}）
										</Text>
										<Text size="xs" type="tertiary">
											可区分全职工作、实习与独立项目经历
										</Text>
									</div>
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
														type: "work",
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
										type="text"
									>
										添加经历
									</Button>
								</div>

								{jobs.length > 0 && (
									<div className="flex flex-col divide-y divide-border-secondary">
										{jobs.map(({ id, value: job }, i) => {
											const err = jobErrors[i];
											return (
												<div
													className="flex flex-col gap-3 py-4 first:pt-1 last:pb-0"
													key={id}
												>
													<div className="flex items-center justify-between gap-2">
														<Text size="xs" type="secondary" weight="medium">
															经历 {i + 1}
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

													<Form.Field label="经历类型" layout="vertical">
														<RadioGroup
															aria-label={`第 ${i + 1} 段经历类型`}
															className="flex flex-wrap gap-x-4 gap-y-1.5"
															disabled={submitting}
															onChange={(nextType) => {
																if (isExperienceType(nextType))
																	updateJob(id, "type", nextType);
															}}
															value={job.type ?? "work"}
														>
															{EXPERIENCE_TYPES.map((t) => (
																<Radio key={t} value={t}>
																	{EXPERIENCE_TYPE_NAMES[t]}
																</Radio>
															))}
														</RadioGroup>
													</Form.Field>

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
															rows={3}
															value={job.description}
														/>
													</Form.Field>
												</div>
											);
										})}
									</div>
								)}
							</section>

							<section className="flex flex-col gap-3 py-5">
								<Text size="sm" weight="medium">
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
							</section>
						</div>
					</ScrollArea>

					<footer className="flex shrink-0 items-center justify-between gap-3 border-border-secondary border-t bg-container px-6 py-3">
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
							onClick={() => void submit()}
							type="primary"
						>
							{chosenCandidate
								? `关联到「${chosenCandidate.name}」`
								: target === "new" || candidates.length === 0
									? "作为独立人才入池"
									: "请选择归属后入池"}
						</Button>
					</footer>
				</section>
			</main>
		</div>
	);
}
