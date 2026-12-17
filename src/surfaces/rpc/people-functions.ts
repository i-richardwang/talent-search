import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { organizations } from "#/capabilities/admin/accounts";
import { executeQuery } from "#/capabilities/executor";
import { peoplePage } from "#/capabilities/people/data";
import { personPage, personPageInput } from "#/capabilities/people/queries";
import { quickLookup as lookup } from "#/capabilities/quick-lookup";
import { tableQuery } from "#/kernel/paging";
import { authenticated } from "./auth-functions";

export const fetchPerson = createServerFn({ method: "GET" })
	.middleware([authenticated])
	.validator(personPageInput)
	.handler(({ data, context }) =>
		executeQuery(personPage, context.viewer, "ui", data),
	);

export const dataList = createServerFn({ method: "GET" })
	.middleware([authenticated])
	.validator(tableQuery)
	.handler(({ data, context }) =>
		peoplePage({ account: context.viewer.id }, data.q, data.page),
	);

export const quickLookup = createServerFn({ method: "GET" })
	.middleware([authenticated])
	.validator(z.object({ q: z.string().max(60).optional() }).optional())
	.handler(({ context, data }) => lookup(context.viewer.id, data?.q ?? ""));

/** 当前账号权限范围内的组织，供清单共享与外部资料可见范围选择。 */
export const loadMyOrganizations = createServerFn({ method: "GET" })
	.middleware([authenticated])
	.handler(({ context }) => organizations(context.viewer.id));
