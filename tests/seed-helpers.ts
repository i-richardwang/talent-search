import { and, eq, sql } from "drizzle-orm";
import { pruneOrphanPhrases } from "#/capabilities/corpus/phrases";
import { removeSourceIn } from "#/capabilities/pool/candidates";
import { changePersonOwnerIn } from "#/capabilities/pool/person-owners";
import {
	changeTouchIn,
	recordTouchIn,
} from "#/capabilities/pool/person-touches";
import { changeListIn } from "#/capabilities/sourcing/lists";
import type { OwnerMutation, TouchTakeover } from "#/kernel/candidates";
import { DomainError } from "#/kernel/errors";
import type { Touch } from "#/kernel/touch";
import type { SourcingCommand } from "#/kernel/workspace-ops";
import type { Actor } from "#/platform/auth/access";
import { db } from "#/platform/db";
import {
	copilotMessage as message,
	copilotSession as session,
} from "#/platform/db/schema";
import { withTransaction } from "#/platform/db/transaction";

export async function removeSource(user: string, sourceId: string) {
	const { removedPerson, needsDerive } = await withTransaction((c) =>
		removeSourceIn(c, user, sourceId),
	);
	await pruneOrphanPhrases();
	return { removedPerson, needsDerive };
}

export async function changePersonOwner(
	user: string,
	input: OwnerMutation,
	confirmed = false,
) {
	return withTransaction(async (c) => {
		const change = await changePersonOwnerIn(c, user, input);
		if (change.needsConfirm && !confirmed)
			throw new DomainError(change.needsConfirm);
		const { updated, skipped, changedIds } = change;
		return { updated, skipped, changedIds };
	});
}

export async function addTouch(
	user: string,
	personId: string,
	touch: Touch,
	takeover?: TouchTakeover,
	confirmed = false,
) {
	return withTransaction(async (c) => {
		const done = await recordTouchIn(c, user, personId, touch, takeover);
		if (done.needsConfirm && !confirmed)
			throw new DomainError(done.needsConfirm);
	});
}

export async function changeTouch(
	user: string,
	id: number,
	input: Touch | null,
) {
	return withTransaction(
		async (c) => (await changeTouchIn(c, user, id, input)).personId,
	);
}

export async function changeList(user: string, input: SourcingCommand) {
	const { list, added, existing, skipped, addedIds } = await withTransaction(
		(c) => changeListIn(c, user, input),
	);
	return { list, added, existing, skipped, addedIds };
}

export async function createCopilotSession(
	actor: Actor,
	{ title, searchRootId }: { title: string; searchRootId?: string },
) {
	const [created] = await db
		.insert(session)
		.values({
			ownerId: actor.id,
			title: title
				.trim()
				.replace(/\s+/g, " ")
				.slice(0, 200)
				.replace(/[\uD800-\uDBFF]$/, ""),
			searchRootId: searchRootId ?? null,
		})
		.returning();
	if (!created) throw new Error("未能新建对话");
	return {
		id: created.id,
		title: created.title,
		searchRootId: created.searchRootId,
		latestTurnId: created.searchRootId,
		running: false,
		createdAt: created.createdAt.toISOString(),
		updatedAt: created.updatedAt.toISOString(),
	};
}

type MessageInput = Omit<
	typeof message.$inferInsert,
	"sessionId" | "createdAt" | "id"
>;
export async function appendCopilotMessage(
	actor: Actor,
	sessionId: string,
	input: MessageInput,
) {
	return db.transaction(async (tx) => {
		const [row] = await tx
			.update(session)
			.set({ updatedAt: sql`clock_timestamp()` })
			.where(and(eq(session.id, sessionId), eq(session.ownerId, actor.id)))
			.returning({ id: session.id });
		if (!row) throw new DomainError("找不到这段对话");
		const [saved] = await tx
			.insert(message)
			.values({ ...input, sessionId })
			.returning({ id: message.id });
		if (!saved) throw new Error("未能保存消息");
		return saved.id;
	});
}
