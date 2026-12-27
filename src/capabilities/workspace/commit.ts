import "@tanstack/react-start/server-only";

import { isDeepStrictEqual } from "node:util";
import type { PoolClient } from "pg";
import { DomainError } from "#/kernel/errors";
import {
	type CommitOutcome,
	type CommitReceipt,
	type CopilotBatch,
	type CopilotDraftChange,
	type CopilotStoredProposal,
	copilotStoredProposal,
	obsoleteRevision,
	proposalRows,
	type WorkspaceOp,
	workspaceOps,
} from "#/kernel/workspace-ops";
import type { Actor } from "#/platform/auth/access";
import { asReader } from "#/platform/db/snapshot";
import { withTransaction } from "#/platform/db/transaction";
import { assertModuleEnabled } from "#/platform/runtime/deployment";
import {
	commitWithin,
	IdempotencyConflict,
	operationsSchemaFor,
	settleCommitted,
} from "../executor";
import {
	editRows,
	finishedProposal,
	mergeDraft,
	planDraft,
	staleDraft,
} from "./proposals";
import { operationTargets } from "./references";
import { readCopilotMessage } from "./sessions";

const mismatch = () => new DomainError("操作与提议不一致，请刷新对话");

function checkSelection(
	proposal: CopilotStoredProposal,
	keys: string[],
	ops: WorkspaceOp[],
) {
	const index = new Map(proposalRows(proposal).map((row) => [row.key, row]));
	if (keys.length !== ops.length || new Set(keys).size !== keys.length)
		throw mismatch();
	const rows = keys.map((key) => index.get(key));
	if (rows.some((row) => !row)) throw mismatch();
	if (
		proposal.committed ||
		proposal.committedOps ||
		rows.some((row) => row?.done)
	)
		return true;
	for (const [i, row] of rows.entries()) {
		if (
			!row?.op ||
			obsoleteRevision(row.op) ||
			!isDeepStrictEqual(row.op, ops[i])
		)
			throw mismatch();
	}
	return false;
}

/** 即便只是重放回执，也不能让旧提议绕过现在的可见范围。 */
async function assertVisible(tx: PoolClient, actor: Actor, ops: WorkspaceOp[]) {
	if (
		!operationsSchemaFor(actor, "copilot")?.safeParse({ operations: ops })
			.success
	)
		throw new DomainError("当前账号不能执行这些操作");
	const { people, lists, touches } = operationTargets(ops);
	if (!people.size && !lists.size && !touches.size) return;
	const {
		rows: [row],
	} = await asReader(tx, actor.id, () =>
		tx.query<{ visible: boolean }>(
			`select
			(select count(*) from person_card where person_id=any($1::text[]))=$2 and
			(select count(*) from sourcing_list where id=any($3::text[]))=$4 and
			(select count(*) from person_touch where id=any($5::bigint[]))=$6 as visible`,
			[
				[...people],
				people.size,
				[...lists],
				lists.size,
				[...touches],
				touches.size,
			],
		),
	);
	if (!row?.visible) throw new DomainError("部分内容已不可见，请刷新对话");
}

function progress(
	proposal: CopilotStoredProposal,
	keys: string[],
	ops: WorkspaceOp[],
	receipts: CommitReceipt[],
) {
	const completed = [...(proposal.completed ?? [])];
	for (const receipt of receipts) {
		if (receipt.status === "failed") continue;
		const key = keys[receipt.index];
		const op = ops[receipt.index];
		if (!key || !op) throw mismatch();
		completed.push({ key, op, receipt });
	}
	if (completed.length < proposal.operations.length + proposal.ambiguous.length)
		return { completed };
	return finishedProposal(completed);
}

async function lockedProposal(
	tx: PoolClient,
	actor: Actor,
	sessionId: string,
	messageId: number,
) {
	const {
		rows: [message],
	} = await tx.query<{ proposal: unknown }>(
		`select m.proposal from copilot_message m join copilot_session s on s.id=m.session_id
			 where m.id=$1 and m.session_id=$2 and s.owner_id=$3 and m.role='assistant' and m.proposal is not null
			 for update of m`,
		[messageId, sessionId, actor.id],
	);
	if (!message) throw new DomainError("操作不存在，请刷新对话");
	return copilotStoredProposal.parse(message.proposal);
}

export async function editCopilotDraft(
	actor: Actor,
	{
		sessionId,
		messageId,
		revision,
		change,
	}: {
		sessionId: string;
		messageId: number;
		revision: number;
		change: CopilotDraftChange;
	},
) {
	assertModuleEnabled("copilot");
	const previous = (await readCopilotMessage(actor, sessionId, messageId))
		?.proposal;
	if (!previous || (previous.revision ?? 0) !== revision) throw staleDraft();
	const keys = proposalRows(previous).map((r) => r.key);
	const edited = editRows(previous, [change]);
	const planned = await planDraft(actor, "ui", edited);
	await withTransaction(async (tx) => {
		const locked = await lockedProposal(tx, actor, sessionId, messageId);
		const next = mergeDraft(locked, { revision, keys, messageId }, planned);
		const changed = proposalRows(edited).flatMap((r) =>
			!r.done && r.op && !obsoleteRevision(r.op) ? [r.op] : [],
		);
		if (changed.length) await assertVisible(tx, actor, changed);
		await tx.query("update copilot_message set proposal=$2 where id=$1", [
			messageId,
			next,
		]);
	});
	return (
		(await readCopilotMessage(actor, sessionId, messageId))?.proposal ?? null
	);
}

export async function commitCopilotProposal(
	actor: Actor,
	{
		sessionId,
		messageId,
		revision,
		operations,
		digest,
		batch,
	}: {
		sessionId: string;
		messageId: number;
		revision: number;
		operations: WorkspaceOp[];
		digest: string;
		batch?: CopilotBatch;
	},
): Promise<CommitOutcome> {
	assertModuleEnabled("copilot");
	const committed = await withTransaction(async (tx) => {
		const proposal = await lockedProposal(tx, actor, sessionId, messageId);
		const ops = workspaceOps.parse(operations);
		const keys =
			batch?.keys ??
			proposal.operations.map((_, i) => proposal.keys?.[i] ?? `op-${i}`);
		const replayOnly = checkSelection(proposal, keys, ops);
		if (!replayOnly && revision !== (proposal.revision ?? 0))
			throw staleDraft();
		await assertVisible(tx, actor, ops);
		const identity = `copilot:${sessionId}:${proposal.originId ?? messageId}`;
		const done = await commitWithin(tx, actor, "ui", ops, {
			expectedDigest: digest,
			idempotencyKey: batch ? `${identity}:${batch.id}` : identity,
			itemKeys: batch?.keys,
			replayOnly,
			via: "copilot",
		}).catch((error) => {
			if (error instanceof IdempotencyConflict)
				throw new DomainError("这些操作已经执行过了，请刷新对话查看结果");
			throw error;
		});
		if (
			done.status === "committed" &&
			!done.replayed &&
			done.result.applied + done.result.skipped > 0
		) {
			const update = progress(proposal, keys, ops, done.result.receipts);
			await tx.query(
				"update copilot_message set proposal = (proposal - 'completed') || $2::jsonb where id=$1",
				[
					messageId,
					JSON.stringify({ ...update, revision: (proposal.revision ?? 0) + 1 }),
				],
			);
		}
		return done;
	});
	return settleCommitted(committed);
}
