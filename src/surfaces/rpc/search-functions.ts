import { createServerFn } from "@tanstack/react-start";
import { launchCompile, retryCompile } from "#/agents/search/runner";
import {
	currentDeployment,
	searchAssists,
} from "#/capabilities/admin/assembly";
import { executeQuery } from "#/capabilities/executor";
import { validateCommit } from "#/capabilities/search/commit-input";
import { explainThread } from "#/capabilities/search/explain";
import { search, suggest } from "#/capabilities/search/search";
import {
	createTurn,
	deleteSearch,
	loadThread,
} from "#/capabilities/search/turn-store";
import { readPersonMatch } from "#/capabilities/search/turns";
import { linkedLists } from "#/capabilities/sourcing/lists";
import { listHistory } from "#/capabilities/workspace/history";
import { UI_ORIGIN } from "#/kernel/audit";
import { DomainError } from "#/kernel/errors";
import type { ThreadTurn } from "#/kernel/search/explain";
import { KEYWORD_FIELDS, KEYWORD_RULES } from "#/kernel/search/keywords";
import {
	sanitizeFilters,
	sanitizeLimit,
	sanitizeRosterView,
} from "#/kernel/search/params";
import type { SearchOutcome } from "#/kernel/search/result";
import { authenticated } from "./auth-functions";

export const loadWorkbench = createServerFn({ method: "GET" })
	.middleware([authenticated])
	.validator(
		(d: {
			turnId: unknown;
			filters?: unknown;
			limit?: unknown;
			view?: unknown;
		}) => ({
			turnId: String(d.turnId ?? ""),
			filters: sanitizeFilters(d.filters, currentDeployment().modules),
			limit: sanitizeLimit(d.limit),
			view: sanitizeRosterView(d.view),
		}),
	)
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
				currentDeployment().modules.sourcing
					? linkedLists(context.viewer.id, head.id)
					: [],
			]);
			if (!turn.spec) return { thread, lists, result: null };
			return {
				thread,
				lists,
				result: await search(
					turn.spec,
					head.id,
					data.filters,
					data.limit,
					data.view,
				),
			};
		},
	);

/** 打开着的人不在当前加载的名单里时，单独取他在这次搜索里的结论与依据；不重取档案，也不动名单。 */
export const loadPersonMatch = createServerFn({ method: "GET" })
	.middleware([authenticated])
	.validator(
		(d: { turnId: unknown; filters?: unknown; personId: unknown }) => ({
			turnId: String(d.turnId ?? ""),
			filters: sanitizeFilters(d.filters, currentDeployment().modules),
			personId: String(d.personId ?? ""),
		}),
	)
	.handler(({ data, context }) =>
		executeQuery(readPersonMatch, context.viewer, "ui", data),
	);

export const commitTurn = createServerFn({ method: "POST" })
	.middleware([authenticated])
	.validator(validateCommit)
	.handler(async ({ data, context }) => {
		const { turnId, compile } = await createTurn(
			context.viewer.id,
			data.input,
			UI_ORIGIN,
			data.from,
		);
		if (compile) void launchCompile(compile);
		return { turnId };
	});

export const retryTurn = createServerFn({ method: "POST" })
	.middleware([authenticated])
	.validator((d: { turnId: unknown }) => ({ turnId: String(d.turnId ?? "") }))
	.handler(async ({ data, context }) => ({
		started: await retryCompile(context.viewer.id, data.turnId),
	}));

export const recentHistory = createServerFn({ method: "GET" })
	.middleware([authenticated])
	.validator((d: { after?: unknown; size?: unknown }) => ({
		after: d.after,
		size: Number(d.size),
	}))
	.handler(({ data, context }) => listHistory(context.viewer, data));

export const searchAvailability = createServerFn({ method: "GET" })
	.middleware([authenticated])
	.handler(() => searchAssists());

export const suggestTerms = createServerFn({ method: "GET" })
	.middleware([authenticated])
	.validator((d: { field: unknown; q: unknown }) => {
		const field = KEYWORD_FIELDS.find((f) => f === d.field);
		if (!field) throw new DomainError("没有这个框");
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
