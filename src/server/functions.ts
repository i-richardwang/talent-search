import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { pool } from "#/db";
import { PERSON_ROLE, roleMatches } from "#/db/person-role";
import { type Scope, withReadSnapshot } from "#/db/snapshot";
import { AUDIT_VIEWS, type AuditView } from "#/lib/audit";
import { EXPORT_MAX } from "#/lib/export";
import { tableQuery } from "#/lib/paging";
import type { PersonRole } from "#/lib/person-status";
import { escapeLike } from "#/lib/sql";
import { rejudgeOf, TASK_KINDS } from "#/lib/task";
import { validateCommit } from "#/search/commit-input";
import { KEYWORD_FIELDS, KEYWORD_RULES } from "#/search/keywords";
import { sanitizeFilters, sanitizeLimit } from "#/search/params";
import type { SearchOutcome } from "#/search/result";
import { search, suggest } from "#/search/search";
import { organizations } from "./accounts";
import { auditPeople, listAudit, recordPeople } from "./audit";
import { authenticated, requireAbility } from "./auth-functions";
import { peoplePage, personDetail } from "./data";
import { explainThread, type ThreadTurn } from "./explain";
import { recordExport } from "./export";
import { type JobKind, requestManualJob } from "./jobs";
import { understandingConfigured } from "./llm";
import { reviewJudge } from "./review";
import { linkedLists, personLists } from "./sourcing-lists";
import {
	taskLog as runLog,
	setAutomaticDerive,
	type TaskPages,
	tasksState,
} from "./tasks";
import { describeTerm, listTerms, listTermTree } from "./terms";
import {
	createTurn,
	deleteSearch,
	listRecent,
	loadAttempt,
	loadThread,
	processTurn,
	restartTurn,
	type SearchMode,
} from "./turn";

export const loadWorkbench = createServerFn({ method: "GET" })
	.middleware([authenticated])
	.validator((d: { turnId: unknown; filters?: unknown; limit?: unknown }) => ({
		turnId: String(d.turnId ?? ""),
		filters: sanitizeFilters(d.filters),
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
				linkedLists(context.viewer.id, head.id),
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
		lists: await personLists(viewer.id, detail.person.personId),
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
	.handler(() => understandingConfigured());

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

export const logExport = createServerFn({ method: "POST" })
	.middleware([requireAbility("export:run")])
	.validator(
		z
			.array(
				z.object({
					personId: z.string().min(1).max(64),
					accessKey: z.string().regex(/^[a-f0-9]{32}$/),
				}),
			)
			.min(1)
			.max(EXPORT_MAX),
	)
	.handler(({ data, context }) => recordExport(context.viewer.id, data));

export const auditList = createServerFn({ method: "GET" })
	.middleware([requireAbility("audit:read")])
	.validator((d: { q: unknown; page: unknown; view?: AuditView }) => ({
		...tableQuery(d),
		view: z.enum(AUDIT_VIEWS).default("operations").parse(d.view),
	}))
	.handler(({ data }) => listAudit(data.q, data.page, data.view));

export const auditEventPeople = createServerFn({ method: "GET" })
	.middleware([requireAbility("audit:read")])
	.validator(
		z.object({
			id: z.int32().positive(),
			page: z.number().optional(),
		}),
	)
	.handler(({ data }) => auditPeople(data.id, data.page));

export const termTable = createServerFn({ method: "GET" })
	.middleware([authenticated])
	.validator(tableQuery)
	.handler(({ data, context }) =>
		listTerms({ account: context.viewer.id }, data.q, data.page, false),
	);

export const excludedTable = createServerFn({ method: "GET" })
	.middleware([requireAbility("term:review")])
	.validator(tableQuery)
	.handler(({ data, context }) =>
		listTerms({ account: context.viewer.id }, data.q, data.page, true),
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

export const rejudgeTerms = createServerFn({ method: "POST" })
	.middleware([requireAbility("term:review")])
	.validator((raw: unknown) => {
		const rejudge = rejudgeOf(raw);
		if (!rejudge) throw new Error("没有这种重新判定的范围");
		return rejudge;
	})
	.handler(async ({ data, context }): Promise<"queued" | "busy" | "off"> => {
		if (reviewJudge() === "off") return "off";
		return (await requestManualJob(context.viewer.id, {
			kind: "review",
			rejudge: data,
		}))
			? "queued"
			: "busy";
	});

export const tasksStatus = createServerFn({ method: "GET" })
	.middleware([requireAbility("task:manage")])
	.validator(
		(pages: TaskPages): TaskPages =>
			Object.fromEntries(
				TASK_KINDS.map((kind) => [kind, Number(pages?.[kind]) || 1]),
			),
	)
	.handler(({ data }) => tasksState(data));

export const setAutomaticDeriveEnabled = createServerFn({ method: "POST" })
	.middleware([requireAbility("task:manage")])
	.validator((enabled: boolean) => {
		if (typeof enabled !== "boolean")
			throw new Error("请选择开启或关闭自动解析");
		return enabled;
	})
	.handler(({ data, context }) => setAutomaticDerive(context.viewer.id, data));

/** 按需单取单次运行日志，避免状态高频轮询携带大体积日志。 */
export const taskLog = createServerFn({ method: "GET" })
	.middleware([requireAbility("task:manage")])
	.validator(z.object({ runId: z.int32().positive() }))
	.handler(({ data }) => runLog(data.runId));

export const requestTask = createServerFn({ method: "POST" })
	.middleware([requireAbility("task:manage")])
	.validator((kind: JobKind) => {
		if (kind !== "derive" && kind !== "review")
			throw new Error(`没有这种后台任务：${String(kind)}`);
		return kind;
	})
	.handler(
		async ({ data, context }): Promise<{ queued: boolean }> => ({
			queued: await requestManualJob(context.viewer.id, { kind: data }),
		}),
	);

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

export const quickLookup = createServerFn({ method: "GET" })
	.middleware([authenticated])
	.validator(z.object({ q: z.string().max(60).optional() }).optional())
	.handler(({ context, data }) => {
		const raw = (data?.q ?? "").trim();
		const pattern = raw ? `%${escapeLike(raw)}%` : null;
		const userId = context.viewer.id;
		return withReadSnapshot({ account: userId }, async (c) => {
			const [people, lists, searches] = await Promise.all([
				pattern
					? c.query<PersonRole & { personId: string; name: string }>(
							`select p.person_id as "personId", p.name, ${PERSON_ROLE}
 from person_card p
 where p.name ilike $1 or p.emp_id ilike $1 or ${roleMatches("$1")}
 order by p.name, p.person_id limit 6`,
							[pattern],
						)
					: Promise.resolve({ rows: [] }),
				c.query<{ id: string; name: string }>(
					`select l.id, l.name
 from sourcing_list l
 where ($1::text is null or l.name ilike $1 or l.brief ilike $1)
 order by l.status asc, l.updated_at desc, l.id limit 5`,
					[pattern],
				),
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
				people: people.rows,
				lists: lists.rows,
				searches: searches.rows,
			};
		});
	});
