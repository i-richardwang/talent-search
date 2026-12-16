import { useBlocker } from "@tanstack/react-router";
import { LinkIcon } from "lucide-react";
import { useRef, useState } from "react";
import type { Decision } from "#/capabilities/ingestion/decision";
import type { IdentityCandidate } from "#/capabilities/ingestion/match";
import { REVIEW_REASON, type Resume } from "#/capabilities/ingestion/resume";
import { TouchFields } from "#/components/touch-fields";
import { Alert } from "#/components/ui/alert";
import { Button } from "#/components/ui/button";
import { confirmModal } from "#/components/ui/modal";
import { ScrollArea } from "#/components/ui/scroll-area";
import { Tabs } from "#/components/ui/tabs";
import { Text } from "#/components/ui/text";
import { toast } from "#/components/ui/toast";
import { useRangeDraft, VisibilityField } from "#/components/visibility-field";
import type { Touch } from "#/kernel/touch";
import { type ProfileRange, rangeNote } from "#/kernel/visibility";
import { useResumeDraft } from "../-lib/resume-draft";
import { ExperienceFields } from "./experience-fields";
import { IdentityChoice } from "./identity-choice";
import { ProfileFields } from "./profile-fields";
import { ReviewHeader } from "./review-header";

export function ResumeReview({
	candidates,
	capturedOn,
	filename,
	initial,
	initialTouch,
	notice,
	onDecision,
	range: initialRange,
	queue,
	taskId,
	onNavigateQueue,
}: {
	candidates: IdentityCandidate[];
	capturedOn: string;
	filename: string;
	initial: Resume | null;
	initialTouch: Touch | null;
	notice: string;
	onDecision: (c: Decision) => Promise<void>;
	range: ProfileRange;
	queue: readonly { id: string; filename: string }[];
	taskId: string;
	onNavigateQueue: (nextTaskId: string) => void;
}) {
	const [pane, setPane] = useState<"form" | "pdf">("form");
	const form = useResumeDraft({ initial, initialTouch, capturedOn });
	const [target, setTarget] = useState<string>(
		candidates.length === 0 ? "new" : "",
	);
	const [submitting, setSubmitting] = useState(false);
	const visibility = useRangeDraft(initialRange);
	const { range } = visibility;
	const { dirty, setDirty } = form;
	const chosen = candidates.find((c) => c.personId === target);
	// 身份冲突原因已由 IdentityChoice 区块展示，顶部提示条仅展示其他复核原因。
	const alert = notice === REVIEW_REASON.identity ? "" : notice;

	const discard = useRef<Promise<boolean> | null>(null);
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

	function showDecisionError(error: unknown) {
		toast.error(error instanceof Error ? error.message : "操作未完成");
	}

	const canSubmit =
		!submitting &&
		!form.invalid &&
		range !== null &&
		(target === "new" || chosen !== undefined);
	const scope = range && rangeNote(range);
	const scopeSuffix = scope ? `（${scope}）` : "";

	async function submit() {
		if (!canSubmit || !range) return;
		const { draft, pendingTouch: touch } = form;
		try {
			await decide(
				chosen
					? { action: "link", personId: chosen.personId, draft, touch, range }
					: { action: "new", draft, touch, range },
			);
		} catch (error) {
			showDecisionError(error);
		}
	}

	function confirmAbandon() {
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
			<ReviewHeader
				busy={submitting}
				filename={filename}
				onNavigateQueue={onNavigateQueue}
				pdfUrl={pdfUrl}
				queue={queue}
				taskId={taskId}
			/>

			<div className="border-border-secondary border-b px-4 py-2 md:hidden">
				<Tabs
					activeKey={pane}
					items={[
						{ key: "form", label: "确认信息" },
						{ key: "pdf", label: "简历原件" },
					]}
					onChange={(next) => setPane(next === "pdf" ? "pdf" : "form")}
				/>
			</div>

			<main
				className="grid min-h-0 flex-1 grid-cols-1 border-border-secondary border-t md:grid-cols-2"
				id="main"
				tabIndex={-1}
			>
				<section
					aria-label="简历原件"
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

				<section
					aria-label="确认信息"
					className={
						pane === "form"
							? "flex min-h-0 flex-col"
							: "hidden min-h-0 flex-col md:flex"
					}
				>
					<ScrollArea className="min-h-0 flex-1">
						<div className="mx-auto flex w-full max-w-2xl flex-col divide-y divide-border-secondary px-6 py-5">
							{alert && (
								<div className="pb-4">
									<Alert title={alert} type="warning" />
								</div>
							)}
							{candidates.length > 0 && (
								<IdentityChoice
									candidates={candidates}
									disabled={submitting}
									onChange={(value) => {
										if (target !== value) setDirty(true);
										setTarget(value);
									}}
									value={target}
								/>
							)}
							<ProfileFields disabled={submitting} form={form} />
							<ExperienceFields
								capturedOn={capturedOn}
								disabled={submitting}
								form={form}
							/>
							<section className="flex flex-col gap-3 py-5">
								<VisibilityField
									disabled={submitting}
									draft={visibility.draft}
									onChange={(next) => {
										setDirty(true);
										visibility.setDraft(next);
									}}
								/>
							</section>
							<section className="flex flex-col gap-3 py-5">
								<Text size="sm" weight="medium">
									联系记录（选填）
								</Text>
								<TouchFields
									disabled={submitting}
									error={form.touchError}
									onChange={form.setTouch}
									value={form.touch}
								/>
							</section>
						</div>
					</ScrollArea>

					<footer className="flex shrink-0 items-center justify-between gap-3 border-border-secondary border-t bg-container px-6 py-3">
						<Button disabled={submitting} onClick={confirmAbandon} type="text">
							放弃导入
						</Button>
						<Button
							disabled={!canSubmit}
							icon={chosen ? LinkIcon : undefined}
							loading={submitting}
							onClick={submit}
							type="primary"
						>
							{chosen
								? `归到「${chosen.name}」${scopeSuffix}`
								: target === "new"
									? `确认入库${scopeSuffix}`
									: "先选这份简历是谁的"}
						</Button>
					</footer>
				</section>
			</main>
		</div>
	);
}
