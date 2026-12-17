import "@tanstack/react-start/server-only";
import { createHash } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { changePersonOwner } from "#/capabilities/pool/person-owners";
import { activeConditions, queryOfSpec } from "#/capabilities/search/compile";
import {
	compileCondition,
	execute,
	probe,
} from "#/capabilities/search/execute";
import { explainCondition, type Option } from "#/capabilities/search/explain";
import {
	readSegmentTexts,
	saveScores,
	saveVerdicts,
} from "#/capabilities/search/judged";
import { changeList } from "#/capabilities/sourcing/lists";
import { labelsInSentence } from "#/kernel/search/query";
import { sanitizeSpec } from "#/kernel/search/spec";
import type { TraceStep } from "#/kernel/search/trace";
import { recordSearch } from "#/platform/audit/audit";
import { db, pool } from "#/platform/db";
import { searchTurn } from "#/platform/db/schema";
import { withCorpusSnapshot } from "#/platform/db/snapshot";
import type { AccountKey } from "./scenarios";
import { lists, personOwners, searches } from "./search-scenarios";

const rootId = (key: string) => `demo-search-${key}`;
const unclear = (options: Option[]): boolean =>
	options.some(({ rows }) =>
		rows.some(
			(row) =>
				row.kind === "unclear" ||
				(row.kind === "nested" && unclear(row.options)),
		),
	);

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
	const streams = new Map<string, string>(
		(
			await pool.query<{ stream: string; label: string }>(
				"select stream,label from record_stream",
			)
		).rows.map(({ stream, label }) => [stream, label]),
	);
	const results = new Map<string, number>();
	for (const search of searches) {
		const root = rootId(search.key);
		const ownerId = userId(search.owner);
		const rounds =
			"rounds" in search
				? search.rounds.map(({ say, notes, conditions }) => ({
						say,
						notes,
						spec: { query: { conditions } },
					}))
				: [{ say: null, notes: null, spec: search.keywords }];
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
			const { say } = round;
			const id: string = index === 0 ? root : `${root}-${index + 1}`;
			const spec = sanitizeSpec(round.spec);
			const query = queryOfSpec(spec);
			const raw = "query" in round.spec ? round.spec.query : round.spec;
			if (query.conditions.length !== raw.conditions.length)
				throw new Error(`演示搜索含无效条件：${id}`);
			for (const condition of query.conditions) {
				const compiled = await compileCondition(condition);
				if (!compiled.ok)
					throw new Error(
						`演示条件「${condition.label}」：${compiled.problem}`,
					);
				if (unclear((await explainCondition(condition, streams)).options))
					throw new Error(`无法解释演示条件「${condition.label}」`);
			}
			const createdAt = new Date(
				now.getTime() - (search.minutesAgo - index * 10) * 60_000,
			);
			const startedAt = new Date(createdAt.getTime() - 4000);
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
					...(say && {
						attempt: `demo-${id}`,
						attemptDone: true,
						trace: [],
						attemptStartedAt: startedAt,
						attemptHeartbeatAt: createdAt,
					}),
				});
				await recordSearch(
					tx,
					ownerId,
					say ?? labelsInSentence(activeConditions(spec)),
				);
			});
			if (say) {
				const pending = await probe(query, root);
				if (
					pending.conditions.some((condition) => condition.problem) ||
					pending.total === null
				)
					throw new Error(`演示搜索无法执行：${say}`);
				const ids = pending.unconfirmed.map((item) => item.experienceId);
				const decisions = ids.length
					? await withCorpusSnapshot({ chain: root }, async (store) => {
							const { rows } = await store.execute<{
								id: number;
								person_id: string;
							}>(
								sql`select id,person_id from experience where id=any(${sql.param(ids)}::int[])`,
							);
							const owners = new Map(
								rows.map(({ id, person_id }) => [id, person_id]),
							);
							const texts = await readSegmentTexts(store, ids);
							return pending.unconfirmed.flatMap(
								({ condition, experienceId }) => {
									const owner = owners.get(experienceId);
									const text = texts.get(experienceId);
									const criterion = condition.seek?.criterion;
									if (!owner || !text || !criterion)
										throw new Error(`缺少候选经历 ${experienceId}`);
									if (deferred.has(owner)) return [];
									const score = scoreOf.get(owner);
									return [
										{
											criterion,
											content: text.content,
											text: text.text,
											score,
										},
									];
								},
							);
						})
					: [];
				const verdicts = decisions.map(({ criterion, content, score }) => ({
					criterion,
					content,
					fits: score !== undefined,
				}));
				const scores = decisions.flatMap(
					({ criterion, content, text, score }) =>
						score === undefined
							? []
							: [
									{
										criterion,
										content,
										textKey: createHash("sha256").update(text).digest("hex"),
										score,
									},
								],
				);
				const trace: TraceStep[] = [];
				if (verdicts.length)
					trace.push({
						tool: "judge",
						at: createdAt.getTime() - 2000,
						fits: scores.length,
						unfit: verdicts.length - scores.length,
					});
				if (scores.length)
					trace.push({
						tool: "score",
						at: createdAt.getTime() - 1000,
						segments: scores.length,
					});
				await db.transaction(async (tx) => {
					await saveVerdicts(root, verdicts, tx);
					await saveScores(root, scores, tx);
					await tx
						.update(searchTurn)
						.set({ trace })
						.where(eq(searchTurn.id, id));
				});
			}
			const outcome = await execute(query, root);
			if (outcome.results.length === 0)
				throw new Error(`演示搜索无结果：${id}`);
			if (index === rounds.length - 1) {
				const matched = new Set(outcome.results.map((r) => r.person.personId));
				for (const entry of scored)
					if (!matched.has(entry.id))
						throw new Error(`演示搜索 ${id} 未命中预置评分对象：${entry.key}`);
				if (pendingPeople.length > 0) {
					const remaining = await probe(query, root);
					const unconfirmedIds = remaining.unconfirmed.map(
						(item) => item.experienceId,
					);
					const unconfirmedPeople = new Set(
						unconfirmedIds.length
							? (
									await pool.query<{ person_id: string }>(
										"select person_id from experience where id=any($1::int[])",
										[unconfirmedIds],
									)
								).rows.map((row) => row.person_id)
							: [],
					);
					for (const entry of pendingPeople)
						if (!unconfirmedPeople.has(entry.id))
							throw new Error(
								`演示搜索 ${id} 未保留待确认候选人：${entry.key}`,
							);
				}
			}
			results.set(search.key, outcome.total);
			parent = id;
		}
	}

	for (const assignment of personOwners) {
		const targetPerson = personId(assignment.person);
		await changePersonOwner(userId(assignment.owner), {
			action: "claim",
			personId: targetPerson,
		});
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
		const { list } = await changeList(user, {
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
				await changeList(user, {
					kind: "list_upsert_member",
					listId: list,
					personId: personId(person),
					note,
				});
		for (const [person, stage] of Object.entries(entry.stages ?? {}))
			await changeList(user, {
				kind: "list_upsert_member",
				listId: list,
				personId: personId(person),
				stage,
			});
		if (entry.archived)
			await changeList(user, {
				kind: "list_set_status",
				listId: list,
				status: "archived",
			});
	}
	return results;
}
