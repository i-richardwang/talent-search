import "@tanstack/react-start/server-only";
import type { Rejudge } from "#/lib/task";
import { runCorpusAgent } from "#/server/corpus-agent";
import { discardStale, type Judge, openWords } from "./judgment";
import type { Report } from "./report";
import { guideIdentity } from "./review-guide";
import type { CorpusWriter } from "./session";
import {
	applyJudgments,
	collectWords,
	renameItems,
	sendBack,
} from "./vocabulary";

export async function review(
	session: CorpusWriter,
	report: Report,
	judge: Exclude<Judge, "off">,
	rejudge: Rejudge | null,
): Promise<void> {
	const { client, outsideWriter } = session;
	const identity = guideIdentity();
	await discardStale(client, report, identity);
	await applyJudgments(client, report);
	// 退回须在 applyJudgments 之后执行，避免队列中旧判定覆盖本次退回。
	if (rejudge) await sendBack(client, report, rejudge);
	await collectWords(session, report);
	let failure: { error: unknown } | undefined;
	if (judge === "model") {
		if ((await openWords(client, identity, 1)).length)
			failure = await outsideWriter(() =>
				runCorpusAgent("review", report).then(
					() => undefined,
					(error) => ({ error }),
				),
			);
		await applyJudgments(client, report);
	} else {
		const { rows } = await client.query<{ waiting: number }>(
			"select count(*)::int as waiting from review_word where guide_identity=$1 and judge is null",
			[identity],
		);
		report(`  判定由外部完成，队列里还有 ${rows[0]?.waiting ?? 0} 个词等着判`);
	}
	await renameItems(client, report);
	if (failure) throw failure.error;
}
