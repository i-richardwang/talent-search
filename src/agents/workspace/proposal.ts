import "@tanstack/react-start/server-only";
import type { ProposalInput } from "#/capabilities/executor";
import {
	type DraftEdit,
	editRows,
	planDraft,
	staleDraft,
} from "#/capabilities/workspace/proposals";
import { readCopilotMessage } from "#/capabilities/workspace/sessions";
import { DomainError } from "#/kernel/errors";
import {
	type CopilotMessage,
	type CopilotResume,
	type CopilotStoredProposal,
	proposalRows,
} from "#/kernel/workspace-ops";
import type { Actor } from "#/platform/auth/access";
import type { TurnCodec } from "./codec";

type Pending = { proposal: CopilotStoredProposal; resume?: CopilotResume };

export function proposalEditor(
	actor: Actor,
	sessionId: string | undefined,
	messages: CopilotMessage[],
	codec: TurnCodec,
) {
	let staged: Pending | undefined;
	const groups = new Map<string, string>();

	async function open(resume: ProposalInput["resume"]): Promise<Pending> {
		if (typeof resume !== "number") {
			if (
				!resume &&
				messages.some((m) => m.proposal?.messageId && !m.proposal.committed)
			)
				throw new DomainError("请指定继续哪份待办，只有新事项才填 new");
			return {
				proposal: { operations: [], ambiguous: [], previews: [], digest: null },
			};
		}
		const target = messages[resume - 1]?.proposal;
		if (!target?.messageId || !sessionId) throw staleDraft();
		const { messageId, revision = 0 } = target;
		const proposal = (await readCopilotMessage(actor, sessionId, messageId))
			?.proposal;
		if (!proposal || (proposal.revision ?? 0) !== revision) throw staleDraft();
		return {
			proposal,
			resume: {
				messageId,
				revision,
				keys: proposalRows(proposal).map((r) => r.key),
			},
		};
	}

	function resolve(row: ProposalInput["rows"][number]): DraftEdit {
		if ("key" in row) return row;
		const range = row.ref
			? codec.sourceRange(row.ref)
			: { start: 0, end: messages.at(-1)?.text.length ?? 0 };
		if (!range) throw new DomainError("请使用本次原话中的提及");
		const source = { messageId: 0, ...range };
		if ("op" in row) return { source, op: row.op };
		if (row.ref && !groups.has(row.ref))
			groups.set(row.ref, crypto.randomUUID());
		return {
			source,
			item: {
				draft: row.draft,
				reason: row.reason,
				...codec.candidatesFor(row.ref),
				...(row.ref && { groupKey: groups.get(row.ref) }),
			},
		};
	}

	async function apply(
		{ resume, rows }: ProposalInput,
		privateOmitted: boolean,
	) {
		const current = staged ?? (await open(resume));
		if (
			staged &&
			(resume === "new"
				? staged.resume
				: typeof resume === "number" &&
					(!staged.resume ||
						messages[resume - 1]?.proposal?.messageId !==
							staged.resume.messageId))
		)
			throw new DomainError("请一次只整理一份待办");
		const edited = editRows(current.proposal, rows.map(resolve));
		if (privateOmitted) edited.privateOmitted = true;
		const proposal = await planDraft(actor, "copilot", edited);
		staged = { ...current, proposal };
		return {
			removed: rows.flatMap((r) => ("remove" in r ? [r.key] : [])),
			rows: proposalRows(proposal)
				.filter((r) => !r.done)
				.map(({ key, op, preview }) => ({
					key,
					status: preview?.status ?? "待选人",
					...(op && { kind: op.kind }),
					...(op && "personId" in op && { personId: op.personId }),
					...(op &&
						"touch" in op && {
							touched: op.touch.touched,
							intent: op.touch.intent,
							nextFollowUp: op.touch.nextFollowUp,
						}),
				})),
		};
	}
	function current() {
		if (!staged) return;
		const { resume, proposal } = staged;
		if (resume || proposal.operations.length || proposal.ambiguous.length)
			return staged;
	}
	return { apply, current };
}
