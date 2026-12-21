import { createServerFn } from "@tanstack/react-start";
import { processTurn } from "#/agents/search/runner";
import { validateCommit } from "#/capabilities/search/commit-input";
import { explainThread } from "#/capabilities/search/explain";
import { search, suggest } from "#/capabilities/search/search";
import {
	createTurn,
	deleteSearch,
	listRecent,
	loadAttempt,
	loadThread,
	restartTurn,
} from "#/capabilities/search/turn-store";
import { linkedLists } from "#/capabilities/sourcing/lists";
import type { ThreadTurn } from "#/kernel/search/explain";
import { KEYWORD_FIELDS, KEYWORD_RULES } from "#/kernel/search/keywords";
import { sanitizeFilters, sanitizeLimit } from "#/kernel/search/params";
import type { SearchOutcome } from "#/kernel/search/result";
import { profileConfigured } from "#/platform/ai/router";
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

export const searchAvailability = createServerFn({ method: "GET" })
	.middleware([authenticated])
	.handler(() => ({
		understanding: profileConfigured("understanding"),
		assessAvailable: profileConfigured("assess"),
	}));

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
