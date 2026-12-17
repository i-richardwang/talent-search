import { createServerFn } from "@tanstack/react-start";
import {
	describeTerm,
	listTerms,
	listTermTree,
} from "#/capabilities/corpus/terms";
import { tableQuery } from "#/kernel/paging";
import { authenticated } from "./auth-functions";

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

export const termTree = createServerFn({ method: "GET" })
	.middleware([authenticated])
	.handler(({ context }) => listTermTree({ account: context.viewer.id }));
