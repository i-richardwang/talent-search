import "@tanstack/react-start/server-only";
import { DomainError } from "#/kernel/errors";
import type { CommitOutcome, WorkspaceOp } from "#/kernel/workspace-ops";
import type { Actor } from "#/platform/auth/access";
import { withTransaction } from "#/platform/db/transaction";
import { assertModuleEnabled } from "#/platform/runtime/deployment";
import {
	commitWithin,
	IdempotencyConflict,
	settleCommitted,
} from "../executor";

/**
 * 执行 AI 助手整理出的一份提议。digest 是用户在卡片上确认的那份预检；数据变了就什么都不执行，交回最新的预检。
 * 业务改动、审计、幂等回执与提议上的「已执行」标记同在一个事务：要么全部落下，要么都没有。
 * 同一份提议重复确认（连点、两个标签页、断线重试）只执行一次，之后都拿到第一次的回执。
 */
export async function commitCopilotProposal(
	actor: Actor,
	{
		sessionId,
		messageId,
		operations,
		digest,
	}: {
		sessionId: string;
		messageId: number;
		operations: WorkspaceOp[];
		digest: string;
	},
): Promise<CommitOutcome> {
	assertModuleEnabled("copilot");
	const committed = await withTransaction(async (tx) => {
		const proposal = await tx.query(
			`select 1 from copilot_message m join copilot_session s on s.id=m.session_id
			 where m.id=$1 and m.session_id=$2 and s.owner_id=$3 and m.role='assistant' and m.proposal is not null
			 for update of m`,
			[messageId, sessionId, actor.id],
		);
		if (!proposal.rowCount) throw new DomainError("操作不存在，请刷新对话");
		const done = await commitWithin(tx, actor, "ui", operations, {
			expectedDigest: digest,
			idempotencyKey: `copilot:${sessionId}:${messageId}`,
			via: "copilot",
		}).catch((error) => {
			if (error instanceof IdempotencyConflict)
				throw new DomainError("这些操作已经执行过了，请刷新对话查看结果");
			throw error;
		});
		if (done.status === "committed" && !done.replayed) {
			const { receipts, ...counts } = done.result;
			await tx.query(
				"update copilot_message set proposal = proposal || $2::jsonb where id=$1",
				[
					messageId,
					JSON.stringify({
						committedOps: operations,
						committed: counts,
						receipts,
					}),
				],
			);
		}
		return done;
	});
	return settleCommitted(committed);
}
