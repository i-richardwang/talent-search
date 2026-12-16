import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { processTurn } from "#/agents/search/runner";
import { organizations } from "#/capabilities/admin/accounts";
import {
	describeTerm,
	listTerms,
	listTermTree,
} from "#/capabilities/corpus/terms";
import { searchPersonCards } from "#/capabilities/people/cards";
import { peoplePage, personDetail } from "#/capabilities/people/data";
import { validateCommit } from "#/capabilities/search/commit-input";
import { explainThread, type ThreadTurn } from "#/capabilities/search/explain";
import { KEYWORD_FIELDS, KEYWORD_RULES } from "#/capabilities/search/keywords";
import { sanitizeFilters, sanitizeLimit } from "#/capabilities/search/params";
import type { SearchOutcome } from "#/capabilities/search/result";
import { search, suggest } from "#/capabilities/search/search";
import {
	createTurn,
	deleteSearch,
	listRecent,
	loadAttempt,
	loadThread,
	restartTurn,
	type SearchMode,
} from "#/capabilities/search/turn-store";
import { linkedLists, personLists } from "#/capabilities/sourcing/lists";
import { tableQuery } from "#/kernel/paging";
import { escapeLike } from "#/kernel/sql";
import { profileConfigured } from "#/platform/ai/router";
import { recordPeople } from "#/platform/audit/audit";
import { pool } from "#/platform/db";
import { type Scope, withReadSnapshot } from "#/platform/db/snapshot";
import { enabledModules, moduleEnabled } from "#/platform/runtime/deployment";
import { authenticated } from "./auth-functions";

export const loadWorkbench = createServerFn({ method: "GET" })
	.middleware([authenticated])
	.validator((d: { turnId: unknown; filters?: unknown; limit?: unknown }) => ({
		turnId: String(d.turnId ?? ""),
		filters: sanitizeFilters(d.filters, enabledModules()),
		limit: sanitizeLimit(d.limit),
	}))
	.handler(
		async ({
			data,
			context,
		}): Promise<{
			thread: ThreadTurn[];
			lists: Awaited<ReturnType<typeof linkedLists>>;
			result: SearchOutcome | null;
		} | null> => {
			const chain = await loadThread(context.viewer.id, data.turnId);
			const turn = chain?.find((t) => t.id === data.turnId);
			const head = chain?.[0];
			if (!chain || !turn || !head) return null;
			const [thread, lists] = await Promise.all([
				explainThread(chain),
				moduleEnabled("sourcing")
					? linkedLists(context.viewer.id, head.id)
					: [],
			]);
			if (!turn.spec) return { thread, lists, result: null };
			return {
				thread,
				lists,
				result: await search(turn.spec, head.id, data.filters, data.limit),
			};
		},
	);

async function viewed<T extends { person: { personId: string } }>(
	viewer: { id: string },
	personId: string,
	load: (scope: Scope, personId: string) => Promise<T | null>,
) {
	const scope = { account: viewer.id };
	const detail = await load(scope, personId);
	if (!detail) return null;
	await recordPeople(pool, {
		action: "view",
		userId: viewer.id,
		personIds: [detail.person.personId],
	});
	return {
		...detail,
		lists: moduleEnabled("sourcing")
			? await personLists(viewer.id, detail.person.personId)
			: { members: [], matches: [] },
	};
}

export const fetchPerson = createServerFn({ method: "GET" })
	.middleware([authenticated])
	.validator(
		z.object({
			personId: z.string().min(1).max(64),
			listId: z.uuid().optional(),
		}),
	)
	.handler(({ data, context }) =>
		viewed(context.viewer, data.personId, (scope, personId) =>
			personDetail(scope, personId, data.listId),
		),
	);

export const commitTurn = createServerFn({ method: "POST" })
	.middleware([authenticated])
	.validator(validateCommit)
	.handler(async ({ data, context }) => {
		const { turnId, attempt } = await createTurn(
			context.viewer.id,
			data.input,
			data.from,
		);
		if (attempt) void processTurn(turnId, attempt);
		return { turnId };
	});

export const turnAttempt = createServerFn({ method: "GET" })
	.middleware([authenticated])
	.validator((d: { turnId: unknown }) => ({ turnId: String(d.turnId ?? "") }))
	.handler(({ data, context }) => loadAttempt(context.viewer.id, data.turnId));

export const retryTurn = createServerFn({ method: "POST" })
	.middleware([authenticated])
	.validator((d: { turnId: unknown }) => ({ turnId: String(d.turnId ?? "") }))
	.handler(async ({ data, context }) => {
		const attempt = await restartTurn(context.viewer.id, data.turnId);
		if (attempt) void processTurn(data.turnId, attempt);
		return loadAttempt(context.viewer.id, data.turnId);
	});

export const recentSearches = createServerFn({ method: "GET" })
	.middleware([authenticated])
	.validator((d: { after?: unknown; size?: unknown }) => ({
		after: d.after,
		size: Number(d.size),
	}))
	.handler(({ data, context }) =>
		listRecent(context.viewer.id, data.size, data.after),
	);

export const understandingOn = createServerFn({ method: "GET" })
	.middleware([authenticated])
	.handler(() => profileConfigured("understanding"));

export const suggestTerms = createServerFn({ method: "GET" })
	.middleware([authenticated])
	.validator((d: { field: unknown; q: unknown }) => {
		const field = KEYWORD_FIELDS.find((f) => f === d.field);
		if (!field) throw new Error("没有这个框");
		return {
			field,
			q: String(d.q ?? "")
				.trim()
				.slice(0, KEYWORD_RULES[field].max),
		};
	})
	.handler(({ data, context }) =>
		suggest({ account: context.viewer.id }, data.field, data.q),
	);

export const deleteRecent = createServerFn({ method: "POST" })
	.middleware([authenticated])
	.validator((d: { turnId: unknown }) => ({ turnId: String(d.turnId ?? "") }))
	.handler(({ data, context }) => deleteSearch(context.viewer.id, data.turnId));

export const termTable = createServerFn({ method: "GET" })
	.middleware([authenticated])
	.validator(tableQuery)
	.handler(({ data, context }) =>
		listTerms({ account: context.viewer.id }, data.q, data.page, false),
	);

export const termDetail = createServerFn({ method: "GET" })
	.middleware([authenticated])
	.validator((d: { word: unknown }) => ({
		word: String(d.word ?? "").slice(0, 64),
	}))
	.handler(async ({ data, context }) => {
		const term = await describeTerm({ account: context.viewer.id }, data.word);
		return term?.excluded && !context.viewer.abilities["term:review"]
			? null
			: term;
	});

export const dataList = createServerFn({ method: "GET" })
	.middleware([authenticated])
	.validator(tableQuery)
	.handler(({ data, context }) =>
		peoplePage({ account: context.viewer.id }, data.q, data.page),
	);

export const termTree = createServerFn({ method: "GET" })
	.middleware([authenticated])
	.handler(({ context }) => listTermTree({ account: context.viewer.id }));

/** 当前账号权限范围内的组织，供清单共享与外部资料可见范围选择。 */
export const loadMyOrganizations = createServerFn({ method: "GET" })
	.middleware([authenticated])
	.handler(({ context }) => organizations(context.viewer.id));

const LOOKUP_PEOPLE = 6;

export const quickLookup = createServerFn({ method: "GET" })
	.middleware([authenticated])
	.validator(z.object({ q: z.string().max(60).optional() }).optional())
	.handler(({ context, data }) => {
		const raw = (data?.q ?? "").trim();
		const pattern = raw ? `%${escapeLike(raw)}%` : null;
		const userId = context.viewer.id;
		return withReadSnapshot({ account: userId }, async (c) => {
			const [people, lists, searches] = await Promise.all([
				raw ? searchPersonCards(c, raw, LOOKUP_PEOPLE) : Promise.resolve([]),
				moduleEnabled("sourcing")
					? c.query<{ id: string; name: string }>(
							`select l.id, l.name
 from sourcing_list l
 where ($1::text is null or l.name ilike $1 or l.brief ilike $1)
 order by l.status asc, l.updated_at desc, l.id limit 5`,
							[pattern],
						)
					: Promise.resolve({ rows: [] }),
				c.query<{ turnId: string; title: string; mode: SearchMode }>(
					`select t.id as "turnId", coalesce(nullif(root.raw_text, ''), '搜索记录') as title,
 case when root.raw_text <> '' then 'conversation' else 'keyword' end as mode
 from search_turn t
 join search_turn root on root.id = t.root_turn_id
 where t.owner_id = $1
   and not exists (select from search_turn child where child.parent_turn_id = t.id)
   and ($2::text is null or root.raw_text ilike $2 or t.raw_text ilike $2)
 order by t.created_at desc, t.id desc limit 6`,
					[userId, pattern],
				),
			]);
			return {
				people: people.map(
					({ ownerName: _, touchIntent: __, nextFollowUpAt: ___, ...card }) =>
						card,
				),
				lists: lists.rows,
				searches: searches.rows,
			};
		});
	});
