import "@tanstack/react-start/server-only";
import { changePersonOwnerIn } from "#/capabilities/pool/person-owners";
import { execute } from "#/capabilities/search/execute";
import { saveVerdicts } from "#/capabilities/search/judged";
import { loadVerificationPlan } from "#/capabilities/search/verify";
import { changeListIn } from "#/capabilities/sourcing/lists";
import { UI_ORIGIN } from "#/kernel/audit";
import { conditionsOfKeywords } from "#/kernel/search/keywords";
import {
	activeConditions,
	labelsInSentence,
	type QueryCondition,
	withIds,
} from "#/kernel/search/query";
import { listingOf } from "#/kernel/search/result";
import { RESULT_MAX } from "#/kernel/search/weights";
import { recordSearch } from "#/platform/audit/audit";
import { db, pool } from "#/platform/db";
import { conditionFromWhere } from "#/platform/db/sandbox";
import { searchTurn } from "#/platform/db/schema";
import { withTransaction } from "#/platform/db/transaction";
import type { AccountKey } from "./scenarios";
import { lists, personOwners, type Search, searches } from "./search-scenarios";

const rootId = (key: string) => `demo-search-${key}`;

async function conditionsOf(search: Search): Promise<QueryCondition[][]> {
	if ("keywords" in search) return [conditionsOfKeywords(search.keywords)];
	return Promise.all(
		search.rounds.map(async ({ conditions }) =>
			withIds(
				await Promise.all(
					conditions.map(async (written) => {
						const read = await conditionFromWhere(written);
						if (!read.ok)
							throw new Error(`演示条件「${written.label}」：${read.problem}`);
						return read.condition;
					}),
				),
			),
		),
	);
}

export async function seedWorkbench(
	userId: (key: AccountKey) => string,
	people: Map<string, string>,
	now: Date,
) {
	const personId = (key: string) => {
		const id = people.get(key);
		if (!id) throw new Error(`未找到剧本人员 ${key}`);
		return id;
	};
	const results = new Map<string, number>();
	for (const search of searches) {
		const root = rootId(search.key);
		const ownerId = userId(search.owner);
		const said = "rounds" in search ? search.rounds : [];
		const rounds = (await conditionsOf(search)).map((conditions, i) => ({
			say: said[i]?.say ?? null,
			notes: said[i]?.notes,
			spec: { conditions },
		}));
		const scored = Object.entries(
			("scores" in search && search.scores) || {},
		).map(([key, score]) => ({ key, id: personId(key), score }));
		const scoreOf = new Map(scored.map(({ id, score }) => [id, score]));
		const pendingPeople = (("pending" in search && search.pending) || []).map(
			(key) => ({ key, id: personId(key) }),
		);
		const deferred = new Set(pendingPeople.map(({ id }) => id));
		let parent: string | null = null;
		for (const [index, round] of rounds.entries()) {
			const { say, spec } = round;
			const id: string = index === 0 ? root : `${root}-${index + 1}`;
			const createdAt = new Date(
				now.getTime() - (search.minutesAgo - index * 10) * 60_000,
			);
			await db.transaction(async (tx) => {
				await tx.insert(searchTurn).values({
					id,
					ownerId,
					rootTurnId: root,
					parentTurnId: parent,
					rawText: say,
					spec,
					notes: round.notes,
					createdAt,
					...(say && { trace: [] }),
				});
				await recordSearch(
					tx,
					ownerId,
					say ?? labelsInSentence(activeConditions(spec)),
					UI_ORIGIN,
				);
			});
			if (say && scored.length) {
				const plan = await loadVerificationPlan(ownerId, id, {
					mode: "people",
					personIds: scored.map((s) => s.id),
				});
				if (!plan?.ready) throw new Error("演示搜索未就绪");
				for (const p of plan.people) {
					const score = scoreOf.get(p.personId);
					if (!score || deferred.has(p.personId)) continue;
					await saveVerdicts(
						p.claims.flatMap((c) =>
							c.pending.map(({ content }) => ({
								content,
								criterion: c.criterion,
								score,
								verdict: "fit" as const,
								quote: null,
								reason: null,
							})),
						),
					);
				}
			}
			const outcome = listingOf(await execute(spec, root));
			if (!outcome?.results.length) throw new Error(`演示搜索无结果：${id}`);
			if (index === rounds.length - 1) {
				const listed = new Set(outcome.results.map((r) => r.person.personId));
				for (const entry of scored)
					if (!deferred.has(entry.id) && !listed.has(entry.id))
						throw new Error(`演示搜索 ${id} 未命中预置评分对象：${entry.key}`);
				if (pendingPeople.length > 0) {
					const pool = await execute(spec, root, {}, RESULT_MAX, "pool");
					const unread = new Set(
						(listingOf(pool)?.results ?? [])
							.map((r) => r.person.personId)
							.filter((personId) => !listed.has(personId)),
					);
					for (const entry of pendingPeople)
						if (!unread.has(entry.id))
							throw new Error(
								`演示搜索 ${id} 未保留待核验候选人：${entry.key}`,
							);
				}
			}
			results.set(search.key, outcome.total);
			parent = id;
		}
	}

	for (const assignment of personOwners) {
		const targetPerson = personId(assignment.person);
		await withTransaction((c) =>
			changePersonOwnerIn(c, userId(assignment.owner), {
				action: "claim",
				personId: targetPerson,
			}),
		);
		if (assignment.assignedDaysAgo) {
			const assignedAt = new Date(
				now.getTime() - assignment.assignedDaysAgo * 86_400_000,
			);
			await pool.query(
				"update person_owner set assigned_at=$2 where person_id=$1",
				[targetPerson, assignedAt],
			);
		}
	}

	for (const entry of lists) {
		const user = userId(entry.owner);
		await withTransaction(async (c) => {
			const { list } = await changeListIn(c, user, {
				kind: "create_list",
				name: entry.name,
				brief: entry.brief,
				root: entry.search ? rootId(entry.search) : null,
				visibility: entry.visibility,
				orgPath: entry.orgPath ?? null,
				members: Object.keys(entry.members).map((person) => ({
					personId: personId(person),
				})),
			});
			for (const [person, note] of Object.entries(entry.members))
				if (note)
					await changeListIn(c, user, {
						kind: "list_upsert_member",
						listId: list,
						personId: personId(person),
						note,
					});
			for (const [person, stage] of Object.entries(entry.stages ?? {}))
				await changeListIn(c, user, {
					kind: "list_upsert_member",
					listId: list,
					personId: personId(person),
					stage,
				});
			if (entry.archived)
				await changeListIn(c, user, {
					kind: "list_set_status",
					listId: list,
					status: "archived",
				});
		});
	}
	return results;
}
