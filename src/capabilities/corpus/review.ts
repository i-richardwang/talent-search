import "@tanstack/react-start/server-only";
import { limited } from "#/kernel/concurrent";
import type { Judge, Rejudge } from "#/kernel/task";
import { pool } from "#/platform/db";
import { discardStale, openWords } from "./judgment";
import type { Report } from "./report";
import { reviewVersion } from "./review-guide";
import {
	applyJudgments,
	collectWords,
	renameItems,
	sendBack,
} from "./vocabulary";
import type { CorpusSolver } from "./work-queue";

/** 内置判定一页的词数：判完一页就生效一页，到时间停下时前面的页已经算数。 */
const REVIEW_PAGE = 40;

type ReviewRun = {
	judge: Exclude<Judge, "off">;
	rejudge: Rejudge | null;
	/** 内置模型判定时领题作答的处理器。 */
	solve: CorpusSolver;
	/** 中止时在途的模型调用随之取消，判好的词照常生效，随后抛出中止原因。 */
	signal: AbortSignal;
	/** 整轮的时限；到时间后不再开新的一页，剩下的词留给下一轮。 */
	budgetMs: number;
};

export async function review(
	report: Report,
	{ judge, rejudge, solve, signal, budgetMs }: ReviewRun,
): Promise<void> {
	const stop = limited(signal, budgetMs);
	const fnVersion = reviewVersion();
	await discardStale(pool, report, fnVersion, signal);
	await applyJudgments(report, signal);
	// 退回须在 applyJudgments 之后执行，避免队列中旧判定覆盖本次退回。
	if (rejudge) await sendBack(report, rejudge, signal);
	await collectWords(report, signal);
	const waiting = async () => (await openWords(pool, fnVersion)).length;
	let failure: { error: unknown } | undefined;
	if (judge === "model") {
		let after = 0;
		while (!stop.aborted) {
			const page = await solve
				.review(report, { after, signal: stop, limit: REVIEW_PAGE })
				.catch((error: unknown) => ({ error }));
			await applyJudgments(report, signal);
			if ("error" in page) {
				failure = page;
				break;
			}
			if (page.last === null) break;
			after = page.last;
		}
		signal.throwIfAborted();
		const left = failure ? 0 : await waiting();
		if (left && stop.aborted)
			report(`  这一轮的时间用完了，还有 ${left} 个词留到下一轮判`);
	} else {
		report(`  判定由外部完成，队列里还有 ${await waiting()} 个词等着判`);
	}
	await renameItems(report, signal);
	if (failure) throw failure.error;
}
